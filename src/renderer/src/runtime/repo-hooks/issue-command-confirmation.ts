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
  /** The user's answer for this create alone, not saved as trust. */
  answer?: 'once' | 'declined'
}

export async function confirmIssueCommandReadResult(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId,
  result: IssueCommandReadResult,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  context: HookTrustContext = 'workspace',
  allowedOnce?: string
): Promise<Pick<ConfirmedRuntimeIssueCommand, 'trustDecision' | 'answer'>> {
  if (isCancelled()) {
    return { trustDecision: 'skip' }
  }
  if (isUserOwnedIssueCommand(result)) {
    return { trustDecision: 'run' }
  }
  if (result.status === 'error') {
    return { trustDecision: 'skip' }
  }
  const content = getIssueCommandTrustContent(result)
  if (!content || content === allowedOnce) {
    return { trustDecision: 'run' }
  }
  const approval = await confirmScriptContent(
    state,
    repoId,
    'issueCommand',
    content,
    hostId,
    isCancelled,
    undefined,
    undefined,
    context
  )
  if (approval.decision === 'skip') {
    return {
      trustDecision: 'skip',
      answer: approval.skipReason === 'declined' ? 'declined' : undefined
    }
  }
  const isSavedTrust =
    approval.repoWideTrusted ||
    approval.approvedContentHashes?.includes(approval.approvedContentHash ?? '')
  return { trustDecision: 'run', answer: isSavedTrust ? undefined : 'once' }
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
