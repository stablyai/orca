import {
  planManagedOrcadAutoUpdate,
  type ManagedOrcadAutoUpdateSkip
} from './orcad-managed-update-decision'
import { OrcadCrashLoopError } from '../orcad-managed-crash-loop'
import { materializeOrcadArtifact } from '../../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  OrcadArtifactsUnavailableError,
  OrcadHostUnsupportedError
} from '../../../orcad/diagnostics/orcad-host-unavailable'
import { findIncompleteManagedOrcadMigration } from '../orcad-managed-migration-status'
import {
  ORCAD_ACTIVATION_FENCE_BUSY_CODE,
  ORCAD_ACTIVATION_RECOVERY_REQUIRED_CODE
} from '../../activation/orcad-activation-fence-hold'
import { managedOrcadSlot, resolveLinkedOrcadContext } from '../orcad-managed-runtime-context'
import { withReclaimableOrcadFence } from '../orcad-managed-wake'
import type { OrcadSlotOptions } from '../../activation/orcad-recovery-slot'
import { readOrcadActivationTransaction } from '../../activation/orcad-activation-transaction-store'
import { readOrcadHeldBuild } from '../../activation/orcad-failed-starts'
import { noteOrcadLeavesBun } from '../../activation/orcad-runtime-fallback-store'
import { runManagedOrcadUpdate } from '../orcad-runtime-maintenance'
import { installedFormOfOrcad } from '../orcad-bun-deploy'
import { orcadForConnect } from '../orcad-bun-offer'
import { withManagedOrcadLifecycle } from '../orcad-managed-lifecycle'
import type { OrcadUpdateDeferCode } from '../../activation/orcad-update-plan'
import { readLocalFullVersion } from '../../install/remote-versioned-install'
import { errorMessage } from '#shared/errors/error-message'

export type ManagedOrcadAutoUpdateOutcome =
  | { outcome: 'skipped'; reason: ManagedOrcadAutoUpdateSkip }
  /** This build never became ready on this host, twice. */
  | { outcome: 'skipped'; reason: 'start-failed'; detail: string }
  | { outcome: 'updated'; activeVersion: string }
  | { outcome: 'deferred'; code: string; reason: string }
  /** Candidate rejection or update failure; consult host state before assuming the incumbent serves. */
  | {
      outcome: 'failed'
      reason: string
      /** An earlier update never finished, so this one did not start. */
      interrupted?: true
      /** The host stays locked until recovery settles this update. */
      hostLocked?: true
    }

const WAITING_CODES: ReadonlySet<string> = new Set<
  OrcadUpdateDeferCode | typeof ORCAD_ACTIVATION_FENCE_BUSY_CODE
>([
  ORCAD_ACTIVATION_FENCE_BUSY_CODE,
  'orcad_update_terminals_running',
  'orcad_update_terminal_census_unavailable',
  'orcad_update_strands_live_terminals',
  'orcad_update_daemon_protocol_unverifiable',
  'orcad_update_ends_in_process_terminals',
  'orcad_update_chats_running',
  'orcad_update_legacy_chats',
  'orcad_update_chats_uncounted'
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
    const record = context.activationRecord
    const bundled = await bundledManagedOrcadVersion(context.serverTarget)
    const installed = await installedFormOfOrcad(context, record, bundled)
    const {
      version: candidateVersion,
      switchesRuntime,
      leavesBun
    } = await orcadForConnect(context, record, bundled, installed)
    const planInput = {
      record,
      candidateVersion,
      appVersion: args.appVersion,
      failedBefore: args.failedBefore()
    }
    let plan = planManagedOrcadAutoUpdate(planInput)
    const slot = managedOrcadSlot(context, managed.deployment.remotePort)
    let markedByFailedStarts = false
    if (
      candidateVersion &&
      (plan.action === 'update' ? record.active !== null : plan.reason === 'rolled-back')
    ) {
      const held = await readOrcadHeldBuild(slot, candidateVersion)
      // Nothing else serves a stopped host, so failed starts get one more try per launch: status probes repeat this check.
      if (record.active === null) {
        markedByFailedStarts = !planInput.failedBefore && held?.held === 'start-failed'
        plan = planManagedOrcadAutoUpdate({ ...planInput, markedByFailedStarts })
      } else if (held) {
        return held.held === 'start-failed'
          ? { outcome: 'skipped', reason: 'start-failed', detail: held.reason }
          : { outcome: 'skipped', reason: 'rolled-back' }
      }
    }
    if (plan.action === 'skip') {
      return { outcome: 'skipped', reason: plan.reason }
    }
    args.onUpdating()
    let lockedSkip: ManagedOrcadAutoUpdateSkip | null = null
    try {
      if (leavesBun) {
        await noteLeavesBun(slot, leavesBun)
      }
      const result = await runManagedOrcadUpdate(userDataPath, managed, context, {
        ...(switchesRuntime
          ? { force: 'live-terminals' as const, assessChatRestart: true, keepRunningTurns: true }
          : {}),
        // Another desktop may activate or stop a newer build during upload; recheck under the fence.
        admitRecord: (record) => {
          const locked = planManagedOrcadAutoUpdate({
            record,
            candidateVersion,
            appVersion: args.appVersion,
            failedBefore: false,
            markedByFailedStarts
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
        : {
            outcome: 'failed',
            reason: result.reason,
            ...(result.code === ORCAD_ACTIVATION_RECOVERY_REQUIRED_CODE
              ? { interrupted: true as const }
              : await hostLocked(slot))
          }
    } catch (error) {
      // The host already runs this build; the brake's reason shows on its server status instead.
      if (error instanceof OrcadCrashLoopError) {
        return { outcome: 'skipped', reason: 'current' }
      }
      return { outcome: 'failed', reason: errorMessage(error), ...(await hostLocked(slot)) }
    }
  })
}

/** Whether a failed update left its journal, which only recovery clears. An unanswered read may hide one. */
async function hostLocked(slot: OrcadSlotOptions): Promise<{ hostLocked?: true }> {
  const unfinished = await readOrcadActivationTransaction(slot).catch(() => true)
  return unfinished ? { hostLocked: true } : {}
}

/** Best effort: a host that cannot save the mark must still get off Bun. */
export async function noteLeavesBun(slot: OrcadSlotOptions, bun: string): Promise<void> {
  await withReclaimableOrcadFence(
    slot,
    () => noteOrcadLeavesBun(slot, bun),
    async () => {}
  ).catch((error: unknown) => console.warn('[orcad] Could not save the move to Node:', error))
}

type OrcadTarget = Parameters<typeof materializeOrcadArtifact>[0]

// Packaged templates cannot change during this session; avoid repeated hashing.
const bundledVersions = new Map<OrcadTarget, Promise<string | null>>()

/** This build's orcad version for `target`; null when the build bundles none for it. */
export function bundledManagedOrcadVersion(target: OrcadTarget): Promise<string | null> {
  let version = bundledVersions.get(target)
  if (!version) {
    version = materializeOrcadArtifact(target).then(readLocalFullVersion, (error: unknown) => {
      if (
        error instanceof OrcadHostUnsupportedError ||
        error instanceof OrcadArtifactsUnavailableError
      ) {
        return null
      }
      throw error
    })
    // A transient local failure must not stick for the session.
    version.catch(() => bundledVersions.delete(target))
    bundledVersions.set(target, version)
  }
  return version
}
