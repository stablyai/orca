import type { IssueCommandReadResult } from '../../../../shared/rpc-contract/repo-rpc-results'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { readRuntimeIssueCommand } from '@/runtime/repo-hooks/runtime-hooks-client'
import { hookRepoOwnerHostId } from './hook-owner-resolution'
import { confirmScriptContent, type HookTrustContext } from './hook-script-confirmation'
import { getIssueCommandTrustContent, isUserOwnedIssueCommand } from './issue-command-trust-content'

const NEVER_CANCEL_TRUST_CHECK = (): boolean => false

export type ConfirmedRuntimeIssueCommand = {
  result: IssueCommandReadResult
  template: string
  trustDecision: 'run' | 'skip'
}

export async function confirmIssueCommandReadResult(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId,
  result: IssueCommandReadResult,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  context: HookTrustContext = 'workspace'
): Promise<'run' | 'skip'> {
  if (isCancelled()) {
    return 'skip'
  }
  if (isUserOwnedIssueCommand(result)) {
    return 'run'
  }
  if (result.status === 'error') {
    return 'skip'
  }
  const approval = await confirmScriptContent(
    state,
    repoId,
    'issueCommand',
    getIssueCommandTrustContent(result),
    hostId,
    isCancelled,
    undefined,
    undefined,
    context
  )
  return approval.decision
}

export async function readRuntimeIssueCommandForTrust(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId
): Promise<IssueCommandReadResult> {
  try {
    // Creating a workspace is a user act: it may start the repo's stopped WSL distro.
    return await readRuntimeIssueCommand(hookRepoOwnerHostId(state, repoId, hostId), repoId, {
      wakeWslDistro: true
    })
  } catch {
    return {
      status: 'error',
      localContent: null,
      sharedContent: null,
      effectiveContent: null,
      localFilePath: '',
      source: 'none'
    }
  }
}
