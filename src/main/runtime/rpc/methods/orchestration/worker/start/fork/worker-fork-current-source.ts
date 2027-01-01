import {
  agentPinsAccountHome,
  agentSessionAccountHome,
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { acquiredAgentSessionAccount } from '#shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { readAcpForkSupport } from '../../../../../../../acp/capabilities/acp-fork-support'
import { CLAUDE_STRUCTURED_AGENT } from '../../../../../../../claude/structured/claude-structured-agent-definition'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { adapterSupportsCreateIfDeclared } from '../../../../../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import { structuredAgentRuntimeMetadata } from '../../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { provenAccountId } from '../../../../../../agent-session/records/agent-session-account-move'
import { agentSessionPinnedLaunchDirectory } from '../../../../../../agent-session/records/agent-session-record-launch-directory'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { canonicalOrcaSessionId } from '../../../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../../../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { resolveStructuredWorkerIdentity } from '../../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  structuredWorkerHostScope,
  structuredWorkerOrcaSessionIdForIncarnation
} from '../../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { resolveWorkerConfiguredAgentParams } from '../launch/worker-configured-agent-preflight'
import { resolveExistingWorkerWorkspace } from '../placement/folder-worktree-placement'
import {
  refuseUnmatchedWorkerSelector,
  type WorkerStartSelectorLabel
} from '../worker-start-selector-refusal'
import type { WorkerStartInput } from '../worker-start-input'

const FORK_CURRENT_START_MODE: WorkerStartModeReceipt = {
  mode: 'structured',
  preferred: 'structured',
  reason: 'requested',
  detail: 'Started a forked structured chat session worker from the calling worker.'
}

export type ForkCurrentSource = {
  sourceSessionId: string
  provider: StructuredAgentId
  workspaceId: string
  providerSessionId: string
  accountHome: AgentSessionAccountHome
  fallbackAccountHome?: AgentSessionAccountHome
  pinnedAccountId?: string | null
  pinnedConfigDir?: string | null
  launchDirectory?: string
}

/** True when a clear or rewind transition is pending on the source session record. */
export function hasPendingForkContextTransition(
  record: Pick<AgentSessionRecord, 'conversationCommand' | 'rewind'>
): boolean {
  return (
    (record.conversationCommand?.command === 'clear' &&
      (record.conversationCommand.phase === 'prepared' ||
        record.conversationCommand.state === 'unknown')) ||
    record.rewind?.phase === 'prepared' ||
    record.rewind?.phase === 'provider-succeeded'
  )
}

function invalidForkArg(message: string): never {
  throw new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

function forkUnavailable(message: string, reason: string): never {
  throw new OrchestrationError('capability_unsupported', `${message} No effects were applied.`, {
    effectsApplied: false,
    reason
  })
}

/** Effect-free admission for `--fork-current`, run before any Run, Task, or Dispatch can be created. */
export function assertForkCurrentAdmission(args: {
  params: {
    forkCurrent?: boolean
    on?: string
    terminal?: string
    worktree?: string
    inheritedWorktree?: boolean
  }
  helperCreator: DispatchContextRow | undefined
  caller: OrchestrationEntryCaller | undefined
  followUp: unknown
}): void {
  const { params, helperCreator, caller, followUp } = args
  if (!params.forkCurrent) {
    return
  }
  if (params.on || params.terminal) {
    invalidForkArg('--fork-current cannot be combined with --on or --terminal.')
  }
  const sessionCaller = sessionCallerOf(caller)
  if (!sessionCaller || followUp || !helperCreator) {
    invalidForkArg(
      '--fork-current requires an authenticated active supervised worker session to fork its own current session.'
    )
  }
  if (params.worktree !== undefined && params.worktree !== 'current' && !params.inheritedWorktree) {
    invalidForkArg(
      "--fork-current keeps the calling worker's current local workspace; omit --worktree or pass --worktree current."
    )
  }
}

function resolveCallingWorkerRootSessionId(
  db: OrchestrationDb,
  creator: DispatchContextRow
): string | null {
  if (creator.assignee_orca_session_id) {
    return creator.assignee_orca_session_id
  }
  if (creator.assignee_handle && isStructuredWorkerHandle(creator.assignee_handle)) {
    const identity = resolveStructuredWorkerIdentity(creator.assignee_handle, db)
    if (identity) {
      return identity.sessionId
    }
  }
  return structuredWorkerOrcaSessionIdForIncarnation(creator.process_incarnation)
}

function resolveForkSourceAccountHomes(
  provider: StructuredAgentId,
  record: AgentSessionRecord,
  definition: Parameters<typeof agentPinsAccountHome>[0]
): {
  accountHome: AgentSessionAccountHome
  fallbackAccountHome?: AgentSessionAccountHome
  pinnedAccountId?: string | null
  pinnedConfigDir?: string | null
} {
  const homeKey = (home: AgentSessionAccountHome) =>
    normalizeRuntimePathForLocalPlatform(agentSessionAccountHomePath(home) ?? '', process.platform)
  const pinnedAccountId = provenAccountId(record)
  if (provider === 'claude') {
    const acquired = acquiredAgentSessionAccount(record)
    if (acquired) {
      const activeHome = agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, acquired.recipe.home)
      const acquiredAccountId =
        acquired.recipe.route === 'managed' ? acquired.recipe.accountId : null
      const pinnedConfigDir =
        acquired.recipe.route === 'system' ? acquired.recipe.configDir : undefined
      return {
        accountHome: activeHome,
        ...(homeKey(activeHome) !== homeKey(record.accountHome)
          ? { fallbackAccountHome: record.accountHome }
          : {}),
        pinnedAccountId: acquiredAccountId,
        ...(pinnedConfigDir !== undefined ? { pinnedConfigDir } : {})
      }
    }
  }
  const launchedHome = record.launchedAccount?.accountHome
  if (
    (provider === 'codex' || provider === 'claude') &&
    launchedHome &&
    agentPinsAccountHome(definition, launchedHome) &&
    homeKey(launchedHome) !== homeKey(record.accountHome)
  ) {
    return {
      accountHome: launchedHome,
      fallbackAccountHome: record.accountHome,
      ...(pinnedAccountId !== undefined ? { pinnedAccountId } : {})
    }
  }
  const inheritedConfigDir =
    provider === 'claude' && record.forkedFrom?.pinnedAccountHome === true
      ? record.forkedFrom.pinnedConfigDir
      : undefined
  return {
    accountHome: record.accountHome,
    ...(pinnedAccountId !== undefined ? { pinnedAccountId } : {}),
    ...(inheritedConfigDir !== undefined ? { pinnedConfigDir: inheritedConfigDir } : {})
  }
}

/** Resolve and validate the calling worker's forkable native session strictly from its active Dispatch. */
async function resolveForkCurrentSource(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  caller: OrchestrationEntryCaller | undefined
  helperCreator: DispatchContextRow | undefined
  resolvedWorktree: { id: string; repoId: string; path: string } | undefined
  requestedAgent: string | undefined
}): Promise<ForkCurrentSource> {
  const { runtime, db, caller, helperCreator, resolvedWorktree, requestedAgent } = args
  const sessionCaller = sessionCallerOf(caller)
  if (!sessionCaller || !helperCreator) {
    invalidForkArg(
      '--fork-current requires an authenticated active supervised worker session to fork its own current session.'
    )
  }
  const rootSessionId = resolveCallingWorkerRootSessionId(db, helperCreator)
  if (!rootSessionId) {
    forkUnavailable(
      'Native session forking is unavailable because the calling worker is not running in a forkable structured chat session.',
      'not_structured_session'
    )
  }
  const rootMatchesCaller =
    rootSessionId === sessionCaller.orcaSessionId ||
    (isOrcaSessionId(rootSessionId) &&
      canonicalOrcaSessionId(rootSessionId) === sessionCaller.orcaSessionId)
  if (!rootMatchesCaller) {
    invalidForkArg('--fork-current can only fork the authenticated calling worker session.')
  }
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    forkUnavailable(
      'Native session forking is unavailable because the structured agent-session host is not installed on this runtime.',
      'host_unavailable'
    )
  }
  const located = resolveLineageRunningSession(
    conversationRecordReader(host.deps.store),
    rootSessionId
  )
  if (
    located.kind !== 'here' ||
    host.deps.store.selectWritableRecord(located.sessionId).kind === 'missing'
  ) {
    forkUnavailable(
      "Native session forking is unavailable because the calling worker's structured session cannot be read on this host.",
      'source_session_unavailable'
    )
  }
  const record = host.deps.store.requireWritableRecord(located.sessionId)
  if (!structuredWorkerHostScope(record.location)) {
    forkUnavailable(
      'Native session forking is only available for local non-WSL structured chat sessions.',
      'host_unsupported'
    )
  }
  if (!resolvedWorktree || !worktreeIdsEqual(record.location.workspaceId, resolvedWorktree.id)) {
    invalidForkArg("--fork-current must stay in the calling worker's own local workspace.")
  }
  if (requestedAgent && requestedAgent !== record.provider) {
    invalidForkArg(
      `--fork-current requires the calling worker's agent (${record.provider}); cannot fork into ${requestedAgent}.`
    )
  }
  const metadata = structuredAgentRuntimeMetadata(record.provider)
  const capability = host.deps.agents.capabilities(record.provider)?.fork
  if (
    !metadata ||
    (capability !== 'checkpoint' && capability !== 'tip') ||
    typeof host.deps.adapter.copyConversation !== 'function' ||
    (capability === 'tip' && readAcpForkSupport(record.provider) === 'unsupported') ||
    !host.deps.agents.definition(record.provider) ||
    !adapterSupportsCreateIfDeclared(host.deps.adapter, record.location, record.provider)
  ) {
    forkUnavailable(
      `Native session forking is unavailable for ${record.provider} on this host.`,
      'provider_unsupported'
    )
  }
  if (hasPendingForkContextTransition(record)) {
    forkUnavailable(
      'The calling worker has a pending clear or rewind transition and cannot be forked yet.',
      'context_transition_pending'
    )
  }
  const { head, pendingClear } = activeProviderContext(record)
  const providerSessionId = head ? metadata.sessionHistory.rowSessionId(head) : undefined
  if (!head || pendingClear || !providerSessionId?.trim()) {
    forkUnavailable(
      'The calling worker has no initialized provider conversation to fork yet.',
      'no_provider_session'
    )
  }
  const launchDirectory = agentSessionPinnedLaunchDirectory(record)
  const cwd =
    launchDirectory ?? (await host.deps.resolveWorkspacePath?.(record.location.workspaceId))
  if (!cwd) {
    forkUnavailable(
      "The calling worker's workspace path is unavailable for native session forking.",
      'workspace_unavailable'
    )
  }
  const homes = resolveForkSourceAccountHomes(record.provider, record, metadata.definition)
  return {
    sourceSessionId: record.sessionId,
    provider: record.provider,
    workspaceId: record.location.workspaceId,
    providerSessionId,
    ...homes,
    ...(launchDirectory ? { launchDirectory } : {})
  }
}

/** Resolve workspace, alias, and source session when `--fork-current` is requested. */
export async function prepareForkCurrentLaunch(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  caller: OrchestrationEntryCaller | undefined
  helperCreator: DispatchContextRow | undefined
  params: WorkerStartInput
  existingWorktree: string
  targetLabel: WorkerStartSelectorLabel
  defaultMode: WorkerStartModeReceipt
}): Promise<{
  params: WorkerStartInput
  resolvedWorktree?: { id: string; repoId: string; path: string }
  preflightMode: WorkerStartModeReceipt
  finalizeMode: (mode: WorkerStartModeReceipt) => WorkerStartModeReceipt
  dispatchFields: { forkSourceSessionId?: string }
  placementFields: { forkSource?: ForkCurrentSource }
}> {
  const { runtime, db, caller, helperCreator, params, existingWorktree, targetLabel, defaultMode } =
    args
  if (!params.forkCurrent) {
    return {
      params,
      preflightMode: defaultMode,
      finalizeMode: (mode) => mode,
      dispatchFields: {},
      placementFields: {}
    }
  }
  const resolvedWorktree = await refuseUnmatchedWorkerSelector(targetLabel, () =>
    resolveExistingWorkerWorkspace(runtime, undefined, existingWorktree)
  )
  const resolvedAgentParams = params.agent
    ? await refuseUnmatchedWorkerSelector(targetLabel, () =>
        resolveWorkerConfiguredAgentParams(
          runtime.parts.workers,
          params,
          async () => ({ worktree: existingWorktree }),
          { customAcp: 'start' }
        )
      )
    : params
  const forkSource = await resolveForkCurrentSource({
    runtime,
    db,
    caller,
    helperCreator,
    resolvedWorktree,
    requestedAgent: resolvedAgentParams.agent
  })
  return {
    resolvedWorktree,
    params: params.agent ? resolvedAgentParams : { ...params, agent: forkSource.provider },
    preflightMode: FORK_CURRENT_START_MODE,
    finalizeMode: assertForkCurrentStructuredMode,
    dispatchFields: { forkSourceSessionId: forkSource.sourceSessionId },
    placementFields: { forkSource }
  }
}

function assertForkCurrentStructuredMode(mode: WorkerStartModeReceipt): WorkerStartModeReceipt {
  if (mode.mode !== 'structured') {
    forkUnavailable(
      `Native session forking requires a structured chat session: ${mode.detail}`,
      'structured_mode_unavailable'
    )
  }
  return FORK_CURRENT_START_MODE
}
