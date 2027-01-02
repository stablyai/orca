import type { BackendCoreIpcInvokeChannel } from '#shared/backend/backend-runtime-contract'
import {
  FILESYSTEM_GIT_COMMIT_CHANNELS,
  FILESYSTEM_GIT_INDEX_CHANNELS
} from '#shared/backend/backend-filesystem-ipc-channels'
import { UNINTERRUPTED_WRITE_CHANNELS } from '#shared/backend/backend-runtime-ipc-channels'
import {
  GITHUB_PR_MUTATION_CHANNELS,
  GITHUB_PR_REVIEW_CHANNELS
} from '#shared/github/github-ipc-channels'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

const repeatableReads = new Set<BackendCoreIpcInvokeChannel>([
  'ephemeralVm:listRecipes',
  'ephemeralVm:listRecipeCatalog',
  'ephemeralVm:listRuntimes',
  'ephemeralVm:listPendingCheckouts',
  'ephemeralVm:listCredentialEnvNames',
  'app:holdsStructuredAgentSessions',
  'app:getFloatingTerminalCwd',
  'app:getFloatingMarkdownDirectory',
  'settings:get',
  'ui:get',
  'onboarding:get',
  'gh:checkOrcaStarred',
  'gh:getProjectViewTable',
  'gh:listWorkItems',
  'gh:prCheckDetails',
  'gh:prChecks',
  'gh:prComments',
  'gh:prFileContents',
  'gh:projectWorkItemDetailsBySlug',
  'gh:workItemDetails',
  'gitlab:jobTrace',
  'gitlab:listAssignableUsers',
  'gitlab:listIssues',
  'gitlab:listLabels',
  'gitlab:listMRs',
  'gitlab:listWorkItems',
  'gitlab:rateLimit',
  'gitlab:todos',
  'gitlab:workItemDetails',
  'repos:list',
  'repos:listWslMoved',
  'repos:listHostCatalogSnapshots',
  'projects:list',
  'projectHostSetups:list',
  'projectGroups:list',
  'folderWorkspaces:list',
  'session:list-host-ids',
  'session:list-pure-client-frozen',
  'worktrees:listKnownLocal',
  'worktrees:listKnownForExecutionHost'
])

/** Accepted in one write with the chat's own receipt, so a second send only reads the answer. */
const recordedActs = [
  'agentSession.cancel',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.queuedMessageDelete'
]

/**
 * What a person does waits out an outage. Anything not named here behaves as if nothing could wait,
 * so never add what windows repeat by themselves: on return, on focus or on a timer.
 */
const personsActs = new Set<string>([
  ...UNINTERRUPTED_WRITE_CHANNELS,
  ...FILESYSTEM_GIT_INDEX_CHANNELS,
  ...FILESYSTEM_GIT_COMMIT_CHANNELS,
  // Not git:syncFork, which windows also send by themselves.
  'git:fetch',
  'git:push',
  'git:pull',
  'git:fastForward',
  'git:rebaseFromBase',
  // Not worktrees:create: its Cancel ends only the window's wait, so the window waits before it sends.
  'worktrees:remove',
  'folderWorkspaces:delete',
  // Not the sign-ins, whose Cancel would not reach a held one.
  'claudeAccounts:select',
  'claudeAccounts:remove',
  'claudeAccounts:rename',
  'codexAccounts:select',
  'codexAccounts:remove',
  'codexAccounts:rename',
  'settings:set',
  'preflight:detectAgents',
  'terminal.create',
  'terminal.split',
  'layout.apply',
  // Shows what the acts above changed; a window opens one at a time.
  'layout.subscribe',
  'agentSession.createSupport',
  'agentSession.create',
  // Not sent again: it can change the queue before its receipt is saved.
  'agentSession.queuedMessageSend',
  ...recordedActs
])

export const isPersonsAct = (name: string): boolean => personsActs.has(name)

/** Asks before an act: neither changes anything. */
const questions = new Set(['preflight:detectAgents', 'agentSession.createSupport'])

export const canSendAgain = (name: string, params?: unknown): boolean =>
  questions.has(name) ||
  (recordedActs.some((act) => act === name) &&
    // Ending background work notes its time before it reads the receipt.
    !(typeof params === 'object' && params !== null && 'scope' in params && params.scope))

const changesOutsideTheHold = new Set<string>([
  ...GITHUB_PR_REVIEW_CHANNELS,
  ...GITHUB_PR_MUTATION_CHANNELS,
  'gh:createIssue',
  'gh:updateIssue',
  'gh:addIssueComment',
  'gh:setPRCommentReaction',
  'gh:resolveReviewThread',
  'gh:updateProjectItemField',
  'gh:clearProjectItemField',
  'gh:updateIssueBySlug',
  'gh:updatePullRequestBySlug',
  'gh:addIssueCommentBySlug',
  'gh:updateIssueCommentBySlug',
  'gh:deleteIssueCommentBySlug',
  'gh:updateIssueTypeBySlug',
  'hostedReview:create',
  'hostedReview:createStacked',
  'gitlab:createIssue',
  'gitlab:updateIssue',
  'gitlab:addIssueComment',
  'gitlab:closeMR',
  'gitlab:reopenMR',
  'gitlab:mergeMR',
  'gitlab:updateMR',
  'gitlab:updateMRReviewers',
  'gitlab:addMRComment',
  'gitlab:addMRInlineComment',
  'gitlab:resolveMRDiscussion',
  'gitlab:retryJob',
  'jira:createIssue',
  'jira:updateIssue',
  'jira:addIssueComment',
  'linear:createIssue',
  'linear:updateIssue',
  'linear:addIssueComment',
  'linear:createProject',
  'git:continueRebase',
  'git:abortMerge',
  'git:abortRebase',
  'worktrees:create',
  'worktrees:forgetLocal',
  'worktrees:forceDeletePreservedBranch',
  'folderWorkspaces:create',
  'projects:setSecretBinding',
  'projects:deleteSecretBinding',
  'claudeAccounts:add',
  'claudeAccounts:reauthenticate',
  'codexAccounts:add',
  'codexAccounts:reauthenticate'
])

/** After a lost answer, such a change may have been done. A name not listed keeps the usual text. */
export const mayHaveBeenDone = (name: string, args?: unknown): boolean =>
  !(
    name === 'git:continueRebase' &&
    typeof args === 'object' &&
    args !== null &&
    'action' in args &&
    args.action === 'inspect'
  ) &&
  (changesOutsideTheHold.has(name) || (personsActs.has(name) && !questions.has(name)))

/** Their callers decide what to offer next, so the lost answer reaches them as a value. */
const answersAsValue = new Set<string>([
  ...FILESYSTEM_GIT_INDEX_CHANNELS,
  'git:commit',
  'git:completeMerge',
  'git:fetch',
  'git:push',
  'git:pull',
  'git:fastForward',
  'git:rebaseFromBase',
  'gh:updatePRState',
  'gh:markPRReadyForReview',
  'gitlab:closeMR',
  'gitlab:reopenMR',
  'gitlab:updateMR',
  'projects:setSecretBinding',
  'projects:deleteSecretBinding',
  'worktrees:create'
])

export const answersLossAsValue = (name: string): boolean => answersAsValue.has(name)

export function isRepeatableRead(channel: BackendCoreIpcInvokeChannel, args: unknown[]): boolean {
  if (channel === 'session:get') {
    return args[1] === undefined
  }
  if (channel === 'worktrees:listDetected') {
    const request = args[0]
    return (
      typeof request === 'object' &&
      request !== null &&
      'executionHostId' in request &&
      request.executionHostId === LOCAL_EXECUTION_HOST_ID
    )
  }
  return repeatableReads.has(channel)
}
