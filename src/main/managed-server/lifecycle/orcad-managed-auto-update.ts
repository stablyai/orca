import {
  planManagedOrcadAutoUpdate,
  type ManagedOrcadAutoUpdateSkip
} from './orcad-managed-update-decision'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { OrcadCrashLoopError } from './orcad-managed-crash-loop'
import { materializeOrcadArtifact } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  OrcadArtifactsUnavailableError,
  OrcadHostUnsupportedError
} from '../../orcad/diagnostics/orcad-host-unavailable'
import { findIncompleteManagedOrcadMigration } from './orcad-managed-migration-status'
import { ORCAD_ACTIVATION_FENCE_BUSY_CODE } from '../activation/orcad-activation-fence-hold'
import { managedOrcadInstallDir, resolveLinkedOrcadContext } from './orcad-managed-runtime-context'
import { runManagedOrcadUpdate } from './orcad-runtime-maintenance'
import { withManagedOrcadLifecycle } from './orcad-managed-lifecycle'
import type { OrcadUpdateDeferCode } from '../activation/orcad-update-plan'
import { readLocalFullVersion } from '../install/remote-versioned-install'
import { topUpOrcadBrowserDriver } from '../install/orcad-remote-browser-top-up'

export type ManagedOrcadAutoUpdateOutcome =
  | { outcome: 'skipped'; reason: ManagedOrcadAutoUpdateSkip }
  | { outcome: 'updated'; activeVersion: string }
  | { outcome: 'deferred'; code: string; reason: string }
  /** Candidate rejection or update failure; consult host state before assuming the incumbent serves. */
  | { outcome: 'failed'; reason: string }

const WAITING_CODES: ReadonlySet<string> = new Set<
  OrcadUpdateDeferCode | typeof ORCAD_ACTIVATION_FENCE_BUSY_CODE
>([
  ORCAD_ACTIVATION_FENCE_BUSY_CODE,
  'orcad_update_terminals_running',
  'orcad_update_terminal_census_unavailable',
  'orcad_update_strands_live_terminals',
  'orcad_update_daemon_protocol_unverifiable',
  'orcad_update_ends_in_process_terminals'
])

/** Temporary deferrals retry on later connects; interrupted activations require recovery. */
export function isWaitingOrcadUpdateDeferral(code: string): boolean {
  return WAITING_CODES.has(code)
}

export async function autoUpdateManagedOrcadEnvironment(
  userDataPath: string,
  args: {
    environmentId: string
    appVersion: string
    /** Read under the lifecycle lock to observe prior overlapping attempts. */
    failedBefore: () => boolean
    onUpdating: () => void
  }
): Promise<ManagedOrcadAutoUpdateOutcome> {
  return await withManagedOrcadLifecycle(userDataPath, args.environmentId, async (managed) => {
    // Restarting during migration would race cutover staging.
    if (findIncompleteManagedOrcadMigration(userDataPath, managed.environment.id)) {
      return { outcome: 'skipped', reason: 'migrating' }
    }
    const context = await resolveLinkedOrcadContext(managed.environment, managed.deployment)
    const candidateVersion = await bundledManagedOrcadVersion(context.serverTarget)
    const plan = planManagedOrcadAutoUpdate({
      record: context.activationRecord,
      candidateVersion,
      appVersion: args.appVersion,
      failedBefore: args.failedBefore()
    })
    if (plan.action === 'skip') {
      if (plan.reason === 'current' && candidateVersion) {
        await topUpCurrentSlot(managed.environment.id, context, candidateVersion)
      }
      return { outcome: 'skipped', reason: plan.reason }
    }
    args.onUpdating()
    let lockedSkip: ManagedOrcadAutoUpdateSkip | null = null
    try {
      const result = await runManagedOrcadUpdate(userDataPath, managed, context, {
        // Another desktop may activate or stop a newer build during upload; recheck under the fence.
        admitRecord: (record) => {
          const locked = planManagedOrcadAutoUpdate({
            record,
            candidateVersion,
            appVersion: args.appVersion,
            failedBefore: false
          })
          if (locked.action === 'update') {
            return null
          }
          lockedSkip = locked.reason
          return `Auto-update skipped under the host fence: ${locked.reason}.`
        }
      })
      if (lockedSkip) {
        return { outcome: 'skipped', reason: lockedSkip }
      }
      if (result.outcome !== 'deferred') {
        return { outcome: 'updated', activeVersion: result.activeVersion }
      }
      return isWaitingOrcadUpdateDeferral(result.code)
        ? { outcome: 'deferred', code: result.code, reason: result.reason }
        : { outcome: 'failed', reason: result.reason }
    } catch (error) {
      // The host already runs this build; the brake's reason shows on its server status instead.
      if (error instanceof OrcadCrashLoopError) {
        return { outcome: 'skipped', reason: 'current' }
      }
      return { outcome: 'failed', reason: error instanceof Error ? error.message : String(error) }
    }
  })
}

type OrcadTarget = Parameters<typeof materializeOrcadArtifact>[0]

/** Slots this session already topped up, so a reconnect doesn't probe the host each time. */
// Bounded: a removed host's entry ages out, and a forgotten one only costs another probe.
const toppedUp = new BoundedMap<string, true>({ maxEntries: 256 })

/**
 * A host already running this build may have been installed by one without the optional browser
 * driver (the build's identity leaves it out), so the active slot gets the one this build carries.
 */
async function topUpCurrentSlot(
  environmentId: string,
  context: Awaited<ReturnType<typeof resolveLinkedOrcadContext>>,
  version: string
): Promise<void> {
  const slot = managedOrcadInstallDir(context, version)
  const key = `${environmentId}\n${slot}`
  if (toppedUp.has(key)) {
    return
  }
  // The bundle this session already verified for its version: no second hash per connection.
  const localOrcadDir = bundledDirs.get(context.serverTarget)
  if (!localOrcadDir) {
    return
  }
  const complete = await topUpOrcadBrowserDriver(
    { conn: context.connection, host: context.host, localOrcadDir },
    slot
  ).catch(() => false)
  // Only a slot proven complete is skipped next time; a failed delivery retries on reconnect.
  if (complete) {
    toppedUp.set(key, true)
  }
}

// Packaged templates cannot change during this session; avoid repeated hashing.
const bundledVersions = new Map<OrcadTarget, Promise<string | null>>()

// The verified bundle each version came from, for topping up a current slot without re-verifying.
const bundledDirs = new Map<OrcadTarget, string>()

/** This build's orcad version for `target`; null when the build bundles none for it. */
export function bundledManagedOrcadVersion(target: OrcadTarget): Promise<string | null> {
  let version = bundledVersions.get(target)
  if (!version) {
    version = materializeOrcadArtifact(target).then(
      (dir) => {
        bundledDirs.set(target, dir)
        return readLocalFullVersion(dir)
      },
      (error: unknown) => {
        if (
          error instanceof OrcadHostUnsupportedError ||
          error instanceof OrcadArtifactsUnavailableError
        ) {
          return null
        }
        throw error
      }
    )
    // A transient local failure must not stick for the session.
    version.catch(() => bundledVersions.delete(target))
    bundledVersions.set(target, version)
  }
  return version
}
