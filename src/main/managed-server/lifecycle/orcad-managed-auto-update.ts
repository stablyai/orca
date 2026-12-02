import {
  planManagedOrcadAutoUpdate,
  type ManagedOrcadAutoUpdateSkip
} from './orcad-managed-update-decision'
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
import { compatibleLegacyOrcadSlot } from '../install/orcad-remote-legacy-identity'
import { topUpOrcadBrowserDriver } from '../install/orcad-remote-browser-driver'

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
    const bundle = await bundledManagedOrcad(context.serverTarget)
    const candidateVersion = bundle?.version ?? null
    const plan = planManagedOrcadAutoUpdate({
      record: context.activationRecord,
      candidateVersion,
      appVersion: args.appVersion,
      failedBefore: args.failedBefore()
    })
    const source = bundle && {
      conn: context.connection,
      host: context.host,
      remoteHome: context.remoteHome,
      target: context.serverTarget,
      appVersion: args.appVersion,
      localOrcadDir: bundle.directory
    }
    if (plan.action === 'skip') {
      if (plan.reason === 'current' && source && candidateVersion) {
        await topUpOrcadBrowserDriver(
          source,
          managedOrcadInstallDir(context, candidateVersion),
          candidateVersion
        ).catch((error: unknown) =>
          console.warn('[orcad-install] Could not add the optional browser driver:', error)
        )
      }
      return { outcome: 'skipped', reason: plan.reason }
    }
    let lockedSkip: ManagedOrcadAutoUpdateSkip | null = null
    try {
      if (
        source &&
        candidateVersion &&
        (await compatibleLegacyOrcadSlot(source, context.activationRecord, candidateVersion))
      ) {
        return { outcome: 'skipped', reason: 'current' }
      }
      args.onUpdating()
      const result = await runManagedOrcadUpdate(userDataPath, managed, context, {
        localOrcadDir: bundle?.directory,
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

type Bundle = { directory: string; version: string }

// Packaged templates cannot change during this session; avoid repeated hashing.
const bundledArtifacts = new Map<OrcadTarget, Promise<Bundle | null>>()

/** This build's orcad version for `target`; null when the build bundles none for it. */
export async function bundledManagedOrcadVersion(target: OrcadTarget): Promise<string | null> {
  return (await bundledManagedOrcad(target))?.version ?? null
}

function bundledManagedOrcad(target: OrcadTarget): Promise<Bundle | null> {
  let bundle = bundledArtifacts.get(target)
  if (!bundle) {
    bundle = materializeOrcadArtifact(target).then(
      (directory) => ({
        directory,
        version: readLocalFullVersion(directory)
      }),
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
    bundle.catch(() => bundledArtifacts.delete(target))
    bundledArtifacts.set(target, bundle)
  }
  return bundle
}
