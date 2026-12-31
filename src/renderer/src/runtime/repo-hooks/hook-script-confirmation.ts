import type { AppState } from '@/store/types'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import {
  approvedOrcaHookContentHashes,
  canUseRepoWideTrust,
  isOrcaHookContentApproved,
  isOrcaHookRepoIdOnSeveralHosts,
  type OrcaHookTrustKind
} from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import { projectGroupHookTrustKey } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { MODAL_DISMISSED_KEY } from '@/store/slices/ui/modal-slot-dismissal'
import { hashOrcaHookScript } from './orca-hook-trust'
import { findHookRepo, hookExecutionHostLabel, hookRepoOwnerHostId } from './hook-owner-resolution'
import {
  capturePairedHookTrustPairing,
  isPairedRuntimeHostId,
  reposForPairedHookTrustHost,
  type PairedHookTrustPairing
} from './remote-orca-hook-trust'
import {
  HOOK_TRUST_ABORTED,
  raceHookTrustAbort,
  readPairedTrustSnapshot
} from './hook-trust-prompt-queue'
export {
  HOOK_TRUST_ABORTED,
  raceHookTrustAbort,
  showHookSkippedWarningToast,
  showOrcaYamlReviewInspectionError
} from './hook-trust-prompt-queue'

export type HookTrustContext = 'workspace' | 'vm' | 'automation'
export type SkippedSetupReview =
  | 'created-branch'
  | 'automation'
  | 'deleted-archive'
  | 'changed-archive'
  | 'settings'

function usesVersionedHookTrust(
  state: Pick<AppState, 'repos'>,
  repoId: string,
  context: HookTrustContext,
  hostId?: ExecutionHostId
): boolean {
  const trustRepos = reposForPairedHookTrustHost(state.repos, hostId)
  return context === 'vm' || isOrcaHookRepoIdOnSeveralHosts(trustRepos, repoId)
}

function sharedArchiveFolder(
  state: Pick<AppState, 'repos' | 'projectGroups'>,
  repoId: string,
  scriptKind: OrcaHookTrustKind | undefined,
  hostId: ExecutionHostId | undefined
): string | null {
  if (scriptKind !== 'archive') {
    return null
  }
  const owner = findHookRepo(state, repoId, hostId)
  return owner?.kind === 'folder' ? owner.path : null
}

export function isDesktopHookRepoTrusted(
  state: Pick<AppState, 'repos' | 'projectGroups' | 'trustedOrcaHooks'>,
  repoId: string,
  _context?: HookTrustContext,
  _scriptKind?: OrcaHookTrustKind,
  _hostId?: ExecutionHostId
): boolean {
  return canUseRepoWideTrust(state.trustedOrcaHooks, state.repos, repoId)
}

const NEVER_CANCEL_TRUST_CHECK = (): boolean => false

type HookTrustSkipReason = 'declined' | 'inspection-failed' | 'cancelled' | 'save-failed'

/** A run carries the approved content's hash (empty content included) unless the whole repo is trusted. */
export type HookTrustApproval = {
  decision: 'run' | 'skip'
  approvedContentHash?: string
  /** Previously approved hashes for this scriptKind on the resolved owner host. */
  approvedContentHashes?: readonly string[]
  /** True when repo-wide trust applies on the resolved owner host (even if a hash is also returned). */
  repoWideTrusted?: true
  /** Existing desktop project trust must remain revocable for unpinned automations. */
  projectSetupApproved?: true
  skipReason?: HookTrustSkipReason
  /** The question was closed or replaced rather than answered with "Don't run". */
  dismissed?: true
  /** True when inspection confirmed a non-empty shared script before skipping. */
  hasSharedScript?: boolean
  /** `orca.yaml` is there but broken, so an approved run finds no shared script. */
  unreadable?: true
}

export const SKIP: HookTrustApproval = { decision: 'skip' }
export const RUN_ANY: HookTrustApproval = { decision: 'run', repoWideTrusted: true }

export function skipHookApproval(
  skipReason: HookTrustSkipReason,
  options?: { hasSharedScript?: boolean }
): HookTrustApproval {
  return {
    decision: 'skip',
    skipReason,
    ...(options?.hasSharedScript ? { hasSharedScript: true } : {})
  }
}

export async function readPairedTrustOrSkip(
  hostId: ExecutionHostId | undefined,
  signal?: AbortSignal,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  preCapturedPairing?: PairedHookTrustPairing | null
) {
  const res = await readPairedTrustSnapshot(hostId, signal, isCancelled, preCapturedPairing)
  return res.status === 'local'
    ? {}
    : res.status === 'ok'
      ? { trust: res.trust, pairing: res.pairing }
      : { skip: skipHookApproval(res.status === 'cancelled' ? 'cancelled' : 'inspection-failed') }
}

function resolveConfirmHostId(
  state: AppState,
  repoId: string,
  hostId?: ExecutionHostId,
  inspectedHostId?: ExecutionHostId
): ExecutionHostId | null {
  const explicit = inspectedHostId ?? hostId
  if (explicit) {
    return explicit
  }
  const group = state.projectGroups.find((entry) => projectGroupHookTrustKey(entry) === repoId)
  try {
    return group ? getRepoExecutionHostId(group) : hookRepoOwnerHostId(state, repoId)
  } catch {
    return null
  }
}

type ModalDecisionResolution = {
  decision: 'run' | 'trust' | 'skip'
  persistence?: Promise<PersistedTrustedOrcaHooks | null>
}

export async function confirmScriptContent(
  state: AppState,
  repoId: string,
  scriptKind: OrcaHookTrustKind,
  scriptContent: string,
  hostId?: ExecutionHostId,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  signal?: AbortSignal,
  skippedSetupReview?: SkippedSetupReview,
  context: HookTrustContext = 'workspace',
  inspectedHostId: ExecutionHostId | undefined = hostId,
  effectiveTrustedOrcaHooks?: PersistedTrustedOrcaHooks,
  preCapturedPairing?: PairedHookTrustPairing | null
): Promise<HookTrustApproval> {
  if (isCancelled() || signal?.aborted) {
    return skipHookApproval('cancelled')
  }
  const resolvedHostId = resolveConfirmHostId(state, repoId, hostId, inspectedHostId)
  if (!resolvedHostId) {
    return skipHookApproval('inspection-failed')
  }
  const pairedHost = isPairedRuntimeHostId(resolvedHostId)
  let pairing = pairedHost
    ? (preCapturedPairing ?? capturePairedHookTrustPairing(resolvedHostId))
    : null
  let trustedOrcaHooks = effectiveTrustedOrcaHooks
  if (trustedOrcaHooks === undefined) {
    if (pairedHost) {
      const paired = await readPairedTrustOrSkip(resolvedHostId, signal, isCancelled, pairing)
      if (paired.skip) {
        return paired.skip
      }
      trustedOrcaHooks = paired.trust ?? {}
      pairing = paired.pairing ?? pairing
    } else {
      trustedOrcaHooks = state.trustedOrcaHooks
    }
  } else if (pairedHost && (!pairing || !pairing.isCurrent())) {
    return skipHookApproval('inspection-failed')
  }

  const trustRepos = [...reposForPairedHookTrustHost(state.repos, resolvedHostId)]
  const alreadyTrusted =
    skippedSetupReview === 'settings' || pairedHost
      ? canUseRepoWideTrust(trustedOrcaHooks, trustRepos, repoId)
      : isDesktopHookRepoTrusted(
          { ...state, repos: trustRepos, trustedOrcaHooks },
          repoId,
          context,
          scriptKind,
          resolvedHostId
        )
  if (alreadyTrusted) {
    return RUN_ANY
  }

  const versionOnly = usesVersionedHookTrust(state, repoId, context, resolvedHostId)
  const contentHash = await hashOrcaHookScript(scriptContent)
  if (isCancelled() || signal?.aborted) {
    return skipHookApproval('cancelled')
  }
  if (pairedHost && (!pairing || !pairing.isCurrent())) {
    return skipHookApproval('inspection-failed')
  }
  const approvedWithHashes = (hashes: readonly string[]): HookTrustApproval => ({
    decision: 'run',
    approvedContentHash: contentHash,
    ...(hashes.length > 0 ? { approvedContentHashes: hashes } : {})
  })
  const existingHashes = approvedOrcaHookContentHashes(trustedOrcaHooks, repoId, scriptKind)
  const sharedFolder = sharedArchiveFolder(state, repoId, scriptKind, resolvedHostId)
  // Setup includes command tabs and must match the content the host will run.
  if (
    !scriptContent ||
    (skippedSetupReview !== 'settings' &&
      !(scriptKind === 'setup' && skippedSetupReview === 'automation') &&
      existingHashes.includes(contentHash))
  ) {
    if (scriptKind === 'setup' && scriptContent) {
      return { ...approvedWithHashes(existingHashes), projectSetupApproved: true }
    }
    return approvedWithHashes(scriptContent ? existingHashes : [])
  }

  const repo = findHookRepo(state, repoId, resolvedHostId)
  const repoName = repo?.displayName ?? 'this repository'
  const executionHostName =
    context === 'vm' || scriptKind === 'vmRecipe'
      ? null
      : hookExecutionHostLabel(state, repo, resolvedHostId)
  const previouslyApproved = versionOnly && existingHashes.length > 0

  let cancelledByAbort = false
  let dismissed = false
  const { decision, persistence } = await new Promise<ModalDecisionResolution>((resolve) => {
    let settled = false
    const settle = (
      nextDecision: 'run' | 'trust' | 'skip',
      nextPersistence?: Promise<PersistedTrustedOrcaHooks | null>
    ): void => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', cancel)
      resolve({ decision: nextDecision, persistence: nextPersistence })
    }
    const cancel = (): void => {
      if (settled) {
        return
      }
      cancelledByAbort = true
      settle('skip')
      state.closeModal()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    state.openModal('confirm-orca-yaml-hooks', {
      repoId,
      repoName,
      scriptKind,
      scriptContent,
      contentHash,
      previouslyApproved,
      versionOnly,
      repoWideTrust: !isOrcaHookRepoIdOnSeveralHosts(trustRepos, repoId),
      automation: context === 'automation',
      ...(executionHostName ? { executionHostName } : {}),
      hostId: resolvedHostId,
      ...(pairing ? { pairedTrustPairing: pairing } : {}),
      ...(sharedFolder ? { sharedFolder } : {}),
      ...(skippedSetupReview ? { skippedSetupReview } : {}),
      onResolve: settle,
      [MODAL_DISMISSED_KEY]: () => {
        // Closing the dialog after an answer calls this too.
        dismissed ||= !settled
        settle('skip')
      }
    })
  })
  if (decision === 'skip') {
    return {
      ...skipHookApproval(cancelledByAbort || isCancelled() ? 'cancelled' : 'declined', {
        hasSharedScript: true
      }),
      ...(dismissed ? { dismissed: true as const } : {})
    }
  }
  if (pairedHost && (!pairing || !pairing.isCurrent())) {
    return skipHookApproval('inspection-failed')
  }
  // Run once covers only the commands shown in the dialog.
  let postDecisionTrust = versionOnly || scriptKind !== 'setup' ? trustedOrcaHooks : {}
  const requiresWrite = decision === 'trust' || (versionOnly && Boolean(contentHash))
  if (requiresWrite && (pairedHost || persistence !== undefined)) {
    if (isCancelled() || signal?.aborted) {
      return skipHookApproval('cancelled')
    }
    if (!persistence || (pairedHost && !pairing?.isCurrent())) {
      return skipHookApproval('save-failed', { hasSharedScript: true })
    }
    const savedTrust = await raceHookTrustAbort(
      persistence.catch(() => null),
      signal
    )
    if (savedTrust === HOOK_TRUST_ABORTED || isCancelled() || signal?.aborted) {
      return skipHookApproval('cancelled')
    }
    const trustConfirmed =
      savedTrust !== null &&
      (!pairedHost || Boolean(pairing?.isCurrent())) &&
      (decision === 'trust'
        ? Boolean(savedTrust[repoId]?.all)
        : !versionOnly || isOrcaHookContentApproved(savedTrust, repoId, scriptKind, contentHash))
    if (!trustConfirmed) {
      return skipHookApproval('save-failed', { hasSharedScript: true })
    }
    postDecisionTrust = savedTrust
  }
  return decision === 'trust' && !versionOnly
    ? RUN_ANY
    : {
        ...approvedWithHashes(approvedOrcaHookContentHashes(postDecisionTrust, repoId, scriptKind)),
        ...(canUseRepoWideTrust(postDecisionTrust, trustRepos, repoId)
          ? { repoWideTrusted: true as const }
          : {})
      }
}
