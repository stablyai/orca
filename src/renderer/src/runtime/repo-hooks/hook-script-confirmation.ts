import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PersistedTrustedTopoHooks } from '../../../../shared/workspace-setup/topo-yaml-hook-types'
import {
  canUseRepoWideTrust,
  isTopoHookContentApproved,
  isTopoHookRepoIdOnSeveralHosts,
  isTopoHookRepoTrusted,
  type TopoHookTrustKind
} from '../../../../shared/workspace-setup/hooks/topo-hook-trust-entries'
import { MODAL_DISMISSED_KEY } from '@/store/slices/ui/modal-slot-dismissal'
import { hashTopoHookScript } from './topo-hook-trust'
import { findHookRepo, hookExecutionHostLabel } from './hook-owner-resolution'
import { reposForPairedHookTrustHost } from './remote-topo-hook-trust'

export const HOOK_SKIPPED_WARNING_TOAST_MS = 15_000

export function showHookSkippedWarningToast(args: {
  message: string
  description?: string
  action?: { label: string; onClick: () => void }
  secondaryAction?: { label: string; onClick: () => void }
}): void {
  toast.warning(args.message, {
    duration: HOOK_SKIPPED_WARNING_TOAST_MS,
    ...(args.description ? { description: args.description } : {}),
    ...(args.action ? { action: args.action } : {}),
    ...(args.secondaryAction ? { cancel: args.secondaryAction } : {})
  })
}

export function showTopoYamlReviewInspectionError(): void {
  toast.error(
    translate('worktree.archiveTrust.inspectionFailed', "Couldn't load topo.yaml for approval."),
    {
      description: translate(
        'worktree.archiveTrust.inspectionFailedDescription',
        'Check that the repository host is reachable and topo.yaml is valid, then try again.'
      )
    }
  )
}

export type HookTrustContext = 'workspace' | 'vm' | 'automation'
export type SkippedSetupReview = 'created-branch' | 'automation' | 'deleted-archive' | 'settings'

export function usesVersionedHookTrust(
  state: AppState,
  repoId: string,
  context: HookTrustContext
): boolean {
  return context === 'vm' || isTopoHookRepoIdOnSeveralHosts(state.repos, repoId)
}

/** The folder every workspace shares, where a folder owner's archive runs. */
function sharedArchiveFolder(
  state: Pick<AppState, 'repos' | 'projectGroups'>,
  repoId: string,
  scriptKind: TopoHookTrustKind | undefined,
  hostId: ExecutionHostId | undefined
): string | null {
  if (scriptKind !== 'archive') {
    return null
  }
  const owner = findHookRepo(state, repoId, hostId)
  return owner?.kind === 'folder' ? owner.path : null
}

export function isDesktopHookRepoTrusted(
  state: Pick<AppState, 'repos' | 'projectGroups' | 'trustedTopoHooks'>,
  repoId: string,
  context: HookTrustContext,
  scriptKind?: TopoHookTrustKind,
  hostId?: ExecutionHostId
): boolean {
  return context === 'vm'
    ? canUseRepoWideTrust(state.trustedTopoHooks, state.repos, repoId)
    : isTopoHookRepoTrusted(state.trustedTopoHooks, state.repos, repoId, {
        sharedFolderArchive: sharedArchiveFolder(state, repoId, scriptKind, hostId) !== null
      })
}

const NEVER_CANCEL_TRUST_CHECK = (): boolean => false

export type HookTrustSkipReason = 'declined' | 'inspection-failed' | 'cancelled'

/** A run carries the approved content's hash (empty content included) unless the whole repo is trusted. */
export type HookTrustApproval = {
  decision: 'run' | 'skip'
  approvedContentHash?: string
  skipReason?: HookTrustSkipReason
  /** True when inspection confirmed a non-empty shared script before skipping. */
  hasSharedScript?: boolean
}

export const SKIP: HookTrustApproval = { decision: 'skip' }
export const RUN_ANY: HookTrustApproval = { decision: 'run' }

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

export const HOOK_TRUST_ABORTED = Symbol('hook-trust-aborted')

export function raceHookTrustAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T | typeof HOOK_TRUST_ABORTED> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.resolve(HOOK_TRUST_ABORTED)
  }
  return new Promise<T | typeof HOOK_TRUST_ABORTED>((resolve, reject) => {
    const onAbort = (): void => resolve(HOOK_TRUST_ABORTED)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

export async function confirmScriptContent(
  state: AppState,
  repoId: string,
  scriptKind: TopoHookTrustKind,
  scriptContent: string,
  hostId?: ExecutionHostId,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  signal?: AbortSignal,
  skippedSetupReview?: SkippedSetupReview,
  context: HookTrustContext = 'workspace',
  inspectedHostId: ExecutionHostId | undefined = hostId,
  effectiveTrustedTopoHooks?: PersistedTrustedTopoHooks
): Promise<HookTrustApproval> {
  if (isCancelled() || signal?.aborted) {
    return skipHookApproval('cancelled')
  }
  const trustedTopoHooks = effectiveTrustedTopoHooks ?? state.trustedTopoHooks
  const trustRepos = effectiveTrustedTopoHooks
    ? [...reposForPairedHookTrustHost(state.repos, inspectedHostId)]
    : state.repos
  const trustCheckKind: TopoHookTrustKind =
    skippedSetupReview === 'settings' ? 'archive' : scriptKind
  if (
    isDesktopHookRepoTrusted(
      { ...state, repos: trustRepos, trustedTopoHooks },
      repoId,
      context,
      trustCheckKind,
      hostId
    )
  ) {
    return RUN_ANY
  }

  const versionOnly = usesVersionedHookTrust(state, repoId, context)
  const contentHash = await hashTopoHookScript(scriptContent)
  if (isCancelled() || signal?.aborted) {
    return skipHookApproval('cancelled')
  }
  const approved: HookTrustApproval = { decision: 'run', approvedContentHash: contentHash }
  const existingHash = trustedTopoHooks[repoId]?.[scriptKind]?.contentHash
  const sharedFolder = sharedArchiveFolder(state, repoId, scriptKind, hostId)
  // A folder archive's own approval of this content still counts, as on the phone.
  if (
    !scriptContent ||
    (skippedSetupReview !== 'settings' &&
      (versionOnly || sharedFolder !== null) &&
      isTopoHookContentApproved(trustedTopoHooks, repoId, scriptKind, contentHash))
  ) {
    return approved
  }

  const repo = findHookRepo(state, repoId, hostId)
  const repoName = repo?.displayName ?? 'this repository'
  const executionHostName =
    context === 'vm' || scriptKind === 'vmRecipe'
      ? null
      : hookExecutionHostLabel(state, repo, inspectedHostId)
  const previouslyApproved = versionOnly && Boolean(existingHash)

  let cancelledByAbort = false
  const decision = await new Promise<'run' | 'trust' | 'skip'>((resolve) => {
    let settled = false
    const settle = (decision: 'run' | 'trust' | 'skip'): void => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', cancel)
      resolve(decision)
    }
    const cancel = (): void => {
      // Eviction settles first, so an abort can only close this prompt.
      if (settled) {
        return
      }
      cancelledByAbort = true
      settle('skip')
      state.closeModal()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    state.openModal('confirm-topo-yaml-hooks', {
      repoId,
      repoName,
      scriptKind,
      scriptContent,
      contentHash,
      previouslyApproved,
      versionOnly,
      repoWideTrust: !isTopoHookRepoIdOnSeveralHosts(state.repos, repoId),
      automation: context === 'automation',
      ...(executionHostName ? { executionHostName } : {}),
      ...(inspectedHostId ? { hostId: inspectedHostId } : {}),
      ...(sharedFolder ? { sharedFolder } : {}),
      ...(skippedSetupReview ? { skippedSetupReview } : {}),
      onResolve: settle,
      // Why: eviction must fail closed without stranding the singleton trust queue.
      [MODAL_DISMISSED_KEY]: () => settle('skip')
    })
  })
  return decision === 'trust' && !versionOnly
    ? RUN_ANY
    : decision !== 'skip'
      ? approved
      : skipHookApproval(cancelledByAbort || isCancelled() ? 'cancelled' : 'declined', {
          hasSharedScript: true
        })
}
