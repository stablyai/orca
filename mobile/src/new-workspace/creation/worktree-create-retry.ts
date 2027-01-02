import type { SetupTrustMismatch } from '#shared/worktree/create-types'
import { readSetupTrustMismatch } from './created-worktree-setup-review'
import { EMPTY_ORCA_HOOK_CONTENT_HASH } from '#shared/hashing/orca-hook-content-hash'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  agentLaunchRun,
  agentLaunchReplayRun,
  worktreeCreateRun
} from './mobile-workspace-create-operations'
import {
  CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS,
  getClientWorktreeCreateCandidate,
  getGeneratedWorktreeCreateRetryCandidate,
  isRetryableWorktreeCreateConflict
} from '#shared/new-workspace/worktree-create-retry-policy'
import {
  agentLaunchCreateParams,
  isAgentLaunchUnsupportedRefusal,
  readAgentLaunchCreateOutcome,
  type WorktreeCreateAgentLaunch
} from '../../session/agent-launch/agent-launch-request'
import {
  classifyAgentLaunchReplayRefusal,
  isAgentLaunchReplayUnsupportedRefusal
} from '#shared/agent-launch/contracts/agent-launch-replay-refusal'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import {
  hostCreateCapacityMessage,
  uncertainCreateMessage
} from './runtime/new-workspace-create-copy'
import { BRANCH_CHOICE_NEEDS_NEWER_HOST } from './create-error-words'
import { WORKTREE_CREATE_TIMEOUT_MS } from './workspace-create-timeout'
import type { RepoChoices, WorkspaceCreateParams } from './workspace-create-params'
import type {
  WorktreeCreateIdempotencyProbe,
  WorktreeCreateIdempotencySupport
} from './worktree-create-idempotency-policy'
import {
  sendReplayingAmbiguousDelivery,
  type AmbiguousDeliveryReplay
} from './replay-on-ambiguous-delivery'

// Branches and remote PRs outlive worktrees and escape local preflight dedupe; retry host collision errors with numeric suffixes.

export type WorktreeCreateResult =
  | {
      worktreeId: string
      name: string
      structuredTabId?: string
      warning?: string
      setupTrustMismatch?: SetupTrustMismatch
      /** What the agent started without, as it was sent. */
      promptNotSent?: string
      promptUnconfirmed?: true
    }
  /** `replayed`: the refusal answered a resend after a lost reply; `outcomeUnknown`: host could not confirm the prior attempt. */
  | { error: string; replayed?: true; outcomeUnknown?: true }

export type WorktreeCreateParent = Required<
  Pick<WorkspaceCreateParams, 'parentWorkspace' | 'parentWorkspaceOrigin'>
>

export type CreateWorktreeWithNameRetryArgs = {
  client: RpcClient
  baseName: string
  nameWasGenerated?: boolean
  buildParams: (name: string, attempt: number) => WorkspaceCreateParams
  worktreeCreateIdempotency: WorktreeCreateIdempotencyProbe
  branchIntentSupported?: boolean | Promise<boolean>
  agentLaunch?: WorktreeCreateAgentLaunch
  maxAttempts?: number
  /** The workspace the new worktree is attached to, on every attempt. */
  repoChoices?: RepoChoices
  parent?: WorktreeCreateParent
  /** Pins setup to the content the user approved; repo trust sends none. */
  approvedSetupHash?: string
  mintMutationId?: () => string
  mintLaunchOperationId?: () => string
  /** Saved by the caller for the first attempt, so the same create sent again can't make a second one. */
  startId?: string
}

export async function createWorktreeWithNameRetry(
  args: CreateWorktreeWithNameRetryArgs
): Promise<WorktreeCreateResult> {
  const { client, baseName, buildParams } = args
  // Wait for status before create or slow networks could silently disable safe replay.
  const worktreeCreateIdempotency = await args.worktreeCreateIdempotency
  // Fix the launch route before creating so collision retries cannot change methods.
  let launch = await resolveAgentLaunchRoute(args.agentLaunch, args.approvedSetupHash)
  const maxAttempts = args.maxAttempts ?? CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS
  const mintMutationId = args.mintMutationId ?? defaultWorktreeCreateMutationId
  const mintLaunchOperationId = args.mintLaunchOperationId ?? structuredSessionOperationId
  let lastError: string | null = null
  let lastReplayed = false
  let lastOutcomeUnknown = false
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidateName = args.nameWasGenerated
      ? getGeneratedWorktreeCreateRetryCandidate(baseName, attempt)
      : getClientWorktreeCreateCandidate(baseName, attempt)
    const candidateParams = {
      ...buildParams(candidateName, attempt),
      ...args.repoChoices,
      ...args.parent,
      ...(args.approvedSetupHash ? { approvedSetupHash: args.approvedSetupHash } : {})
    }
    if (
      attempt === 0 &&
      candidateParams.branchIntent &&
      (await args.branchIntentSupported) !== true
    ) {
      return {
        error: BRANCH_CHOICE_NEEDS_NEWER_HOST
      }
    }
    const startId = attempt === 0 ? args.startId : undefined
    // Only advertised idempotency permits replay; use one key per candidate and a new key for each collision suffix.
    const params = worktreeCreateIdempotency
      ? {
          ...candidateParams,
          clientMutationId: startId ? `worktree-create:${startId}` : mintMutationId()
        }
      : candidateParams
    const launchOperationId = launch?.replay ? (startId ?? mintLaunchOperationId()) : null
    const sent = await sendWorktreeCreateResilient(
      client,
      launch,
      launchOperationId,
      launch ? params : legacyCreateParams(params, args.agentLaunch),
      worktreeCreateIdempotency
    )
    let response = sent.response
    let replayed = sent.replayed
    if (
      !response.ok &&
      !sent.replayed &&
      launch &&
      (launchOperationId
        ? isAgentLaunchReplayUnsupportedRefusal(response.error)
        : isAgentLaunchUnsupportedRefusal(response.error))
    ) {
      // Method refusal can mean the client advertisement lagged the probe; downgrade permanently for this create.
      launch = null
      const fallback = await sendWorktreeCreateResilient(
        client,
        null,
        null,
        legacyCreateParams(params, args.agentLaunch),
        worktreeCreateIdempotency
      )
      response = fallback.response
      replayed = fallback.replayed
    }
    // Ledger refusal may follow creation; never retry unnamed. Inspect raw refusal messages for legacy collision handling.
    if (response.ok) {
      let created
      try {
        created = readCreateResult(
          response,
          launch,
          args.agentLaunch?.prompt?.delivery === 'submit'
        )
      } catch {
        // The host reported success. An unreadable receipt cannot rule out a completed create.
        created = null
      }
      if (created) {
        const fallbackName =
          typeof candidateParams.displayName === 'string' && candidateParams.displayName.trim()
            ? candidateParams.displayName
            : candidateName
        return {
          worktreeId: created.worktreeId,
          name: created.displayName?.trim() ? created.displayName : fallbackName,
          ...(created.structuredTabId ? { structuredTabId: created.structuredTabId } : {}),
          ...(created.warning ? { warning: created.warning } : {}),
          ...(created.setupTrustMismatch ? { setupTrustMismatch: created.setupTrustMismatch } : {}),
          ...(created.promptUnconfirmed ? { promptUnconfirmed: true as const } : {}),
          ...(created.promptNotSent && args.agentLaunch?.prompt
            ? { promptNotSent: args.agentLaunch.prompt.text }
            : {})
        }
      }
      return { error: uncertainCreateMessage(false), outcomeUnknown: true }
    }
    lastError = response.error.message
    lastReplayed = replayed
    if (
      response.error.code === RETRY_NOT_REPLAYABLE_CODE ||
      (launch && classifyAgentLaunchReplayRefusal(response.error, replayed) === 'unknown')
    ) {
      lastError = uncertainCreateMessage(false)
      lastOutcomeUnknown = true
      break
    }
    // The host's capacity text is English-only; replayed still marks an earlier send as uncertain.
    if (response.error.code === 'mutation_ledger_full') {
      lastError = hostCreateCapacityMessage()
      break
    }
    // A replayed refusal may follow a create whose reply was lost; another name could be a second worktree.
    if (
      replayed ||
      candidateParams.branchIntent === 'open-existing-v2' ||
      launch?.replay ||
      !isRetryableWorktreeCreateConflict(lastError ?? '')
    ) {
      break
    }
  }
  return {
    error:
      lastError ??
      translate('tasks.worktreeCreateRetry.createFailed', 'Failed to create workspace'),
    ...(lastReplayed ? { replayed: true as const } : {}),
    ...(lastOutcomeUnknown ? { outcomeUnknown: true as const } : {})
  }
}

// worktree.create carries the task and model itself where agent.launch can't run.
function legacyCreateParams(
  params: WorkspaceCreateParams,
  launch: WorktreeCreateAgentLaunch | undefined
): WorkspaceCreateParams {
  if (!launch) {
    return params
  }
  const options = launch.sessionOptions
    ? { startupAgent: launch.agent, startupSessionOptions: { ...launch.sessionOptions } }
    : {}
  if (launch.prompt?.delivery !== 'submit') {
    // A draft already names its agent through createdWithAgent; startupAgent would start it undrafted.
    return params.startupDraft
      ? {
          ...params,
          ...(launch.sessionOptions ? { startupSessionOptions: { ...launch.sessionOptions } } : {})
        }
      : { ...params, ...options }
  }
  const { startupDraft: _startupDraft, ...rest } = params
  return {
    ...rest,
    ...options,
    startupAgent: launch.agent,
    startupPrompt: launch.prompt.text
  }
}

type AgentLaunchRoute = Pick<
  WorktreeCreateAgentLaunch,
  'agent' | 'prompt' | 'sessionOptions' | 'nativeChatDefault'
> & {
  replay: boolean
}

async function resolveAgentLaunchRoute(
  launch: WorktreeCreateAgentLaunch | undefined,
  approvedSetupHash: string | undefined
): Promise<AgentLaunchRoute | null> {
  if (!launch) {
    return null
  }
  const support = await launch.supported
  // A host whose launch receipt can't report skipped setup would drop approved setup silently; worktree.create reports it.
  // An empty pin can only skip setup nobody saw, so it keeps agent.launch.
  // Older hosts without draft-prompt support drop unsent drafts on terminal outcomes, so retain worktree.create there.
  if (
    !support ||
    (launch.prompt?.delivery === 'draft' && !support.supportsDraftPrompt) ||
    (approvedSetupHash &&
      approvedSetupHash !== EMPTY_ORCA_HOOK_CONTENT_HASH &&
      !support.reportsSetupTrustMismatch)
  ) {
    return null
  }
  return {
    agent: launch.agent,
    replay: support.replay,
    ...(launch.prompt ? { prompt: launch.prompt } : {}),
    ...(launch.sessionOptions ? { sessionOptions: launch.sessionOptions } : {}),
    ...(launch.nativeChatDefault !== undefined
      ? { nativeChatDefault: launch.nativeChatDefault }
      : {})
  }
}

// Launch lacks display name; use the candidate until the host resolves it, preserving warnings from either route.
function readCreateResult(
  response: RpcResponse,
  launch: { replay: boolean } | null,
  sentPrompt: boolean
): {
  worktreeId: string
  displayName?: string
  structuredTabId?: string
  warning?: string
  setupTrustMismatch?: SetupTrustMismatch
  promptNotSent?: true
  promptUnconfirmed?: true
} | null {
  if (launch) {
    const operation = launch.replay ? agentLaunchReplayRun : agentLaunchRun
    const result = operation.interpret(response)
    const outcome = readAgentLaunchCreateOutcome(result, sentPrompt)
    const setupTrustMismatch = readSetupTrustMismatch(result)
    return outcome && setupTrustMismatch ? { ...outcome, setupTrustMismatch } : outcome
  }
  const created = worktreeCreateRun.interpret(response)
  const setupTrustMismatch = readSetupTrustMismatch(created)
  const worktreeId = created.worktree.id
  if (!worktreeId.trim()) {
    return null
  }
  const displayName = created.worktree.displayName
  // worktree.create reports terminal startup before an asynchronous prompt write can fail.
  const notice = created.warning?.trim()
  const failed = sentPrompt && created.startupTerminal?.spawned === false
  const unconfirmed = sentPrompt && !failed
  const warning = [
    unconfirmed &&
      translate(
        'newWorkspace.launcher.taskUnconfirmed',
        'Orca couldn’t confirm the task was sent. Check the workspace before sending it again.'
      ),
    notice
  ]
    .filter(Boolean)
    .join(' ')
  return {
    worktreeId,
    ...(typeof displayName === 'string' ? { displayName } : {}),
    ...(warning ? { warning } : {}),
    ...(setupTrustMismatch ? { setupTrustMismatch } : {}),
    ...(failed ? { promptNotSent: true as const } : {}),
    ...(unconfirmed ? { promptUnconfirmed: true as const } : {})
  }
}

// Resend unchanged mutation/operation ids only after ambiguous delivery; a new id would create again.
// Legacy launch cache expires after 60s; only advertised launchOperationId provides durable ledger replay.
function sendWorktreeCreateResilient(
  client: RpcClient,
  launch: AgentLaunchRoute | null,
  launchOperationId: string | null,
  params: WorkspaceCreateParams,
  worktreeCreateIdempotency: WorktreeCreateIdempotencySupport | false
): Promise<{ response: RpcResponse; replayed: boolean }> {
  // Only the selected method's receipt can authorize replay after an ambiguous delivery.
  const launchParams = (operationId: string | null) =>
    launch && agentLaunchCreateParams(launch.agent, params, operationId, launch)
  const replayLaunch = launchParams(null)
  const launchRequest = launchParams(launchOperationId)
  const replay: AmbiguousDeliveryReplay | null = launch
    ? launchOperationId
      ? { kind: 'durable' }
      : null
    : worktreeCreateIdempotency
      ? { kind: 'window', support: worktreeCreateIdempotency }
      : null
  return sendReplayingAmbiguousDelivery(
    client,
    ({ replayOnly }) =>
      replayLaunch && launchRequest
        ? launchOperationId
          ? agentLaunchReplayRun.request(
              client,
              { ...replayLaunch, operationId: launchOperationId },
              { timeoutMs: WORKTREE_CREATE_TIMEOUT_MS }
            )
          : agentLaunchRun.request(client, launchRequest, { timeoutMs: WORKTREE_CREATE_TIMEOUT_MS })
        : worktreeCreateRun.request(
            client,
            replayOnly && worktreeCreateIdempotency && worktreeCreateIdempotency.replayOnly
              ? { ...params, clientMutationReplayOnly: true }
              : params,
            { timeoutMs: WORKTREE_CREATE_TIMEOUT_MS }
          ),
    replay
  )
}

function defaultWorktreeCreateMutationId(): string {
  const randomPart = Math.random().toString(36).slice(2, 10)
  return `worktree-create:${Date.now().toString(36)}:${randomPart}`
}
