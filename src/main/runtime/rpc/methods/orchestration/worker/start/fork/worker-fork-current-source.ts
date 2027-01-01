import {
  agentPinsAccountHome,
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { readAcpForkSupport } from '../../../../../../../acp/capabilities/acp-fork-support'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { adapterSupportsCreateIfDeclared } from '../../../../../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import { structuredAgentRuntimeMetadata } from '../../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { agentSessionPinnedLaunchDirectory } from '../../../../../../agent-session/records/agent-session-record-launch-directory'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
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

export const FORK_CURRENT_START_MODE: WorkerStartModeReceipt = {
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
  launchDirectory?: string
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
  if (caller?.kind === 'peer' || followUp || !helperCreator) {
    invalidForkArg(
      '--fork-current can only be used by an active supervised worker to fork its own current session.'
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

function resolveCodexForkAccountHomes(
  provider: StructuredAgentId,
  record: {
    accountHome: AgentSessionAccountHome
    launchedAccount?: { accountHome: AgentSessionAccountHome }
  },
  definition: Parameters<typeof agentPinsAccountHome>[0]
): { accountHome: AgentSessionAccountHome; fallbackAccountHome?: AgentSessionAccountHome } {
  const launchedHome = record.launchedAccount?.accountHome
  const homeKey = (home: AgentSessionAccountHome) =>
    normalizeRuntimePathForLocalPlatform(agentSessionAccountHomePath(home) ?? '', process.platform)
  if (
    provider === 'codex' &&
    launchedHome &&
    agentPinsAccountHome(definition, launchedHome) &&
    homeKey(launchedHome) !== homeKey(record.accountHome)
  ) {
    return { accountHome: launchedHome, fallbackAccountHome: record.accountHome }
  }
  return { accountHome: record.accountHome }
}

/** Resolve and validate the calling worker's forkable native session strictly from its active Dispatch. */
async function resolveForkCurrentSource(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  helperCreator: DispatchContextRow | undefined
  resolvedWorktree: { id: string; repoId: string; path: string } | undefined
  requestedAgent: string | undefined
}): Promise<ForkCurrentSource> {
  const { runtime, db, helperCreator, resolvedWorktree, requestedAgent } = args
  if (!helperCreator) {
    invalidForkArg(
      '--fork-current can only be used by an active supervised worker to fork its own current session.'
    )
  }
  const rootSessionId = resolveCallingWorkerRootSessionId(db, helperCreator)
  if (!rootSessionId) {
    forkUnavailable(
      'Native session forking is unavailable because the calling worker is not running in a forkable structured chat session.',
      'not_structured_session'
    )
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
  if (
    (record.conversationCommand?.command === 'clear' &&
      (record.conversationCommand.phase === 'prepared' ||
        record.conversationCommand.state === 'unknown')) ||
    record.rewind?.phase === 'prepared' ||
    record.rewind?.phase === 'provider-succeeded'
  ) {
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
  const homes = resolveCodexForkAccountHomes(record.provider, record, metadata.definition)
  return {
    sourceSessionId: record.sessionId,
    provider: record.provider,
    workspaceId: record.location.workspaceId,
    providerSessionId,
    ...homes,
    ...(launchDirectory ? { launchDirectory } : {})
  }
}

/** Resolve workspace, alias, and source session for `--fork-current` before launch preflight. */
export async function prepareForkCurrentLaunch(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  helperCreator: DispatchContextRow | undefined
  params: WorkerStartInput
  existingWorktree: string
  targetLabel: WorkerStartSelectorLabel
}): Promise<{
  forkSource: ForkCurrentSource
  params: WorkerStartInput
  resolvedWorktree: { id: string; repoId: string; path: string } | undefined
}> {
  const { runtime, db, helperCreator, params, existingWorktree, targetLabel } = args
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
    helperCreator,
    resolvedWorktree,
    requestedAgent: resolvedAgentParams.agent
  })
  return {
    forkSource,
    resolvedWorktree,
    params: params.agent ? resolvedAgentParams : { ...params, agent: forkSource.provider }
  }
}

export function assertForkCurrentStructuredMode(
  mode: WorkerStartModeReceipt
): WorkerStartModeReceipt {
  if (mode.mode !== 'structured') {
    forkUnavailable(
      `Native session forking requires a structured chat session: ${mode.detail}`,
      'structured_mode_unavailable'
    )
  }
  return FORK_CURRENT_START_MODE
}
