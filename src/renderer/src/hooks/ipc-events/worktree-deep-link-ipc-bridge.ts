import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { WorktreeDeepLinkOutcome } from '../../../../shared/worktree-deep-link-outcome'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useAppStore } from '../../store'
import { adoptFromEndpoint } from '../../store/host-catalog/endpoint-catalog-adoption'
import type { WorktreeEventRuntime } from './workspace-catalog/worktree-event-runtime'

/** Selects a paired server's worktree as that server's own activation event would; false when this window does not list it. */
async function focusServerWorktree(
  { activateNotifiedWorktree }: WorktreeEventRuntime,
  environmentId: string,
  repoId: string,
  worktreeId: string
): Promise<boolean> {
  const { executionHostId } = adoptFromEndpoint(
    { kind: 'environment', environmentId },
    { kind: 'worktreeEvent', row: { repoId } }
  )
  const store = useAppStore.getState()
  if (
    !(store.repos ?? []).some(
      (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === executionHostId
    )
  ) {
    await store.fetchRuntimeEnvironmentRepos(environmentId)
  }
  await activateNotifiedWorktree(
    { type: 'activateWorktree', repoId, worktreeId },
    { allowRuntimeEnvironment: true, executionHostId }
  )
  return Boolean(useAppStore.getState().getKnownWorktreeById(worktreeId, executionHostId))
}

function notifyMissing(): void {
  toast.info(translate('worktree.deepLink.missing', "Orca couldn't find that workspace."))
}

async function openServerWorktreeLink(
  server: string,
  selector: string,
  worktreeRuntime: WorktreeEventRuntime
): Promise<void> {
  let environmentId: string
  try {
    environmentId = (await window.api.runtimeEnvironments.resolve({ selector: server })).id
  } catch {
    toast.info(
      translate('worktree.deepLink.unpaired', "This Orca isn't paired with that link's server.")
    )
    return
  }
  try {
    // A read: unlike worktree.activate it never wakes a VM or starts a terminal on the server.
    const { worktree } = await callRuntimeRpc<{ worktree: { id: string; repoId: string } }>(
      { kind: 'environment', environmentId },
      'worktree.show',
      { worktree: selector },
      { timeoutMs: 15_000 }
    )
    if (await focusServerWorktree(worktreeRuntime, environmentId, worktree.repoId, worktree.id)) {
      return
    }
  } catch (error) {
    console.warn('[deep-link] worktree link not opened', error)
  }
  notifyMissing()
}

/** orca://worktree links main could not finish: one naming no worktree here, or one on a paired server. */
export function registerWorktreeDeepLinkIpcBridge(
  unsubs: (() => void)[],
  worktreeRuntime: WorktreeEventRuntime
): void {
  const unsubscribe = window.api.ui.onWorktreeLinkOutcome?.((outcome: WorktreeDeepLinkOutcome) => {
    if (outcome.kind === 'missing') {
      notifyMissing()
      return
    }
    void openServerWorktreeLink(outcome.server, outcome.selector, worktreeRuntime)
  })
  if (unsubscribe) {
    unsubs.push(unsubscribe)
  }
}
