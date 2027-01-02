import { withAgentSessionCreatePhase } from '../../../observability/agent-session-instrumentation'
import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import { randomUUID } from 'node:crypto'
import { refreshClaudeStructuredSessionOptions } from '../launch/claude-structured-session-options'
import { StructuredAgentSessionModelEvidence } from '../../../native-chat/agent-session-wire/options/structured-agent-session-model-evidence'
import { claudeReportedModel } from '../turns/claude-structured-execution-observations'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { claudeBackgroundUsageRecorder } from '../../../usage/background-run-usage'
import { claudeProviderHandleLink } from '../lifecycle/claude-structured-owner-identity'
import { claudeProviderHandleLeafUuid } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { ClaudePromptRegistry } from '../permissions/claude-prompt-registry'
import type { ClaudeJournalTranslator } from '../journal/claude-journal-translator-contract'
import type {
  ClaudeSession,
  ClaudeSessionExit,
  ClaudeAcquisitionAttempt,
  ClaudeAcquireCallbacks,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import { ClaudeBackgroundTaskTracker } from '../../background-tasks/claude-background-task-tracker'
import { ClaudeChildWorkDecoder } from '../../child-work/claude-child-work-decoder'
import { ClaudeLiveSchedules } from '../../child-work/claude-live-schedules'
import { ClaudeSlashCommandCatalog } from '../../command-catalog/claude-slash-command-catalog'
import { withClaudeConfigDirEnv } from '../launch/claude-config-dir-pin'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type { ClaudeAcquisitionLaunch } from '../launch/claude-structured-acquisition-launch'
import type { ClaudeNamingGeneration } from '../../conversation-naming/claude-naming-generation'
import { adoptClaudeModelCommand, endedClaudeModelCommand } from '../turns/claude-model-command'
import { readClaudeStartupFacts } from './claude-structured-session-startup'
import { isClaudeNoLoginStartFailure } from './claude-structured-init-proof'
import { claudeLaunchExternalAuth, claudeUsesExternalAuth } from './claude-external-auth'

export function claudeSessionInitialization(input: {
  launch: ClaudeStructuredLaunch
  proof: ClaudeSession['initialization']['proof']
  contextActivity: number
  onLateRefusal: ClaudeSession['initialization']['onLateRefusal']
  startup: ClaudeSession['initialization']['startup']
  connection: ClaudeSession['connection']
  emit: (event: ClaudeStructuredSessionEvent) => void
  naming: ClaudeNamingGeneration | undefined
  requestTimeoutMs: number | undefined
}): ClaudeSession['initialization'] {
  const { launch, proof, contextActivity, onLateRefusal, startup, naming, connection } = input
  const launchExternalAuth = claudeLaunchExternalAuth(launch.env)
  const launchSendsCustomAuthHeader = launchExternalAuth.customAuthHeader === true
  const facts = naming
    ? readClaudeStartupFacts({
        connection,
        initProof: proof,
        sessionId: naming.chat,
        providerSessionId: launch.providerSessionId,
        resumesTranscript: launch.resumesTranscript,
        account: launch.account,
        launchSendsCustomAuthHeader,
        emit: input.emit,
        requestTimeoutMs: input.requestTimeoutMs
      })
    : undefined
  void facts
    ?.then(
      () => naming?.initialized(),
      async (error: unknown) => {
        // Independent startup cleanup remains live after delivery stops.
        proof.reject(error instanceof Error ? error : new Error(String(error)))
        // A no-login answer the send may replay ends through the open, whose host stops this
        // agent: closing it here would make its end the agent's own exit, and the replay waits
        // for that stop's proof. Naming follows the connection's close.
        if (isClaudeNoLoginStartFailure(error)) {
          return
        }
        try {
          await connection.close()
        } finally {
          naming?.failed()
        }
      }
    )
    .catch(() => {})
  return {
    proof,
    ...(facts ? { facts } : {}),
    account: launch.account,
    launchSendsCustomAuthHeader,
    launchExternalAuth,
    ...(launch.accountRecipe ? { accountRecipe: launch.accountRecipe } : {}),
    resumesTranscript: launch.resumesTranscript,
    claudeConfigDir: launch.claudeConfigDir,
    cwd: launch.cwd,
    env: withClaudeConfigDirEnv(launch.env, launch.claudeConfigDir),
    ...(launch.options?.mcpServers ? { mcpServers: launch.options.mcpServers } : {}),
    history: {
      leafUuid: launch.resumeLeafUuid,
      covered: !launch.resumesTranscript || launch.resumeLeafUuid === null,
      contextActivity
    },
    onLateRefusal,
    startup
  }
}

const mintClaudeAcquisitionGeneration = (deps: ClaudeStructuredSessionAdapterDeps) =>
  deps.mintAcquisitionGeneration?.() ?? randomUUID()

export function createClaudeSessionPublication(input: {
  connection: ClaudeSession['connection']
  launch: ClaudeAcquisitionLaunch
  request: StructuredAgentSessionAcquireInput
  deps: ClaudeStructuredSessionAdapterDeps
  leafUuid: string | null
  prompts: ClaudePromptRegistry
  translator: ClaudeJournalTranslator | null
  delivery: ClaudeAcquisitionAttempt['delivery']
  unbindReadingControl?: () => void
  process: AgentSessionAcquisition['process']
  initialization: Omit<
    Parameters<typeof claudeSessionInitialization>[0],
    'launch' | 'connection' | 'requestTimeoutMs'
  >
}): { acquisition: AgentSessionAcquisition; session: ClaudeSession } {
  const acquisitionGeneration = mintClaudeAcquisitionGeneration(input.deps)
  const childWork = new ClaudeChildWorkDecoder(input.translator?.taskInvocations)
  const linkId = input.deps.mintLinkId?.()
  const link = claudeProviderHandleLink({
    sessionId: input.launch.providerSessionId,
    leafUuid: input.leafUuid,
    resumed: input.launch.continuesChain,
    ...(input.launch.forkedFromKey ? { forkedFromKey: input.launch.forkedFromKey } : {}),
    fence: input.request.fence,
    ...(linkId ? { linkId } : {}),
    observedAt: input.deps.now?.() ?? Date.now()
  })
  const resumedHandle =
    input.launch.continuesChain &&
    input.request.identity.providerHandle?.nativeId === input.launch.providerSessionId &&
    claudeProviderHandleLeafUuid(input.request.identity.providerHandle) ===
      input.launch.resumeLeafUuid
      ? { providerSessionId: input.launch.providerSessionId, leafUuid: input.launch.resumeLeafUuid }
      : undefined
  const initialization = claudeSessionInitialization({
    ...input.initialization,
    launch: input.launch,
    connection: input.connection,
    requestTimeoutMs: input.deps.requestTimeoutMs
  })
  const kept = keptClaudeAgentRelay(input.connection)
  return {
    acquisition: {
      process: input.process,
      acquisitionGeneration,
      launchAccount: kept
        ? {
            kind: 'kept',
            ...(input.launch.accountRecipe
              ? { accountAcquisitionGeneration: acquisitionGeneration }
              : {})
          }
        : {
            kind: 'fresh',
            route: input.launch.accountRecipe?.route ?? 'unknown',
            accountHome: agentSessionAccountHome(
              CLAUDE_STRUCTURED_AGENT,
              input.launch.claudeConfigDir
            ),
            ...(input.launch.accountRecipe
              ? {
                  accountAcquisition: {
                    generation: acquisitionGeneration,
                    recipe: input.launch.accountRecipe
                  }
                }
              : {})
          }
    },
    session: {
      connection: input.connection,
      providerSessionId: input.launch.providerSessionId,
      leafUuid: input.leafUuid,
      turnEndLeafUuid: input.launch.resumeLeafUuid,
      ...(resumedHandle ? { persistedHandle: resumedHandle } : {}),
      fence: input.request.fence,
      acquisitionGeneration,
      prompts: input.prompts,
      dispatchWaiters: [],
      retiredDispatchWaiters: [],
      replayContentFallbackBlocked: false,
      backgroundTasks: new ClaudeBackgroundTaskTracker(undefined, (id) =>
        childWork.workflowMembers.has(id)
      ),
      childWork,
      schedules: new ClaudeLiveSchedules(kept !== null || !!input.launch.options?.resume),
      // An unread catalog is unavailable, not empty.
      commands: new ClaudeSlashCommandCatalog(),
      dispatchSequence: 0,
      latestReadDispatchSequence: 0,
      optionMutationSequence: 0,
      options: new Map(input.launch.savedOptions.options),
      capabilities: [],
      reportedOptions: {},
      reportedModelMutation: 0,
      modelEvidence: new StructuredAgentSessionModelEvidence(),
      confirmedOptions: new Set(),
      // Only options included at launch can skip their first control write.
      appliedInputOptions: new Map(
        [...(input.launch.savedOptions.options ?? [])].filter(
          ([key, value]) => key === 'model' || (key === 'effort' && value !== 'ultracode')
        )
      ),
      fastModeAtStart: false,
      ...(input.launch.readOnly
        ? { readOnly: true, recordUsage: claudeBackgroundUsageRecorder(input.launch.cwd) }
        : {}),
      translator: input.translator,
      delivery: input.delivery,
      events: input.request.events,
      ...(input.unbindReadingControl ? { unbindReadingControl: input.unbindReadingControl } : {}),
      link,
      usesExternalAuth: claudeUsesExternalAuth({ launch: initialization.launchExternalAuth }),
      initialization
    }
  }
}

/** Optional reporting keeps the same acquisition and connection as native result publication. */
export function reportClaudeOptions(
  session: ClaudeSession,
  sessions: Map<string, ClaudeSession>,
  input: StructuredAgentSessionAcquireInput,
  timeoutMs: number | undefined,
  attempt: ClaudeAcquisitionAttempt,
  callbacks: ClaudeAcquireCallbacks
): void {
  const sessionId = input.identity.sessionId
  const command = endedClaudeModelCommand(session)
  let commandSelection: ReturnType<typeof adoptClaudeModelCommand>
  void refreshClaudeStructuredSessionOptions(
    session,
    timeoutMs,
    () => sessions.get(sessionId) === session,
    (options) =>
      callbacks.deliver(attempt, sessionId, () =>
        callbacks.emit(session, input.events, {
          type: 'options-reported',
          ...(commandSelection ? { commandSelection } : {}),
          sessionId,
          fence: session.fence,
          acquisitionGeneration: session.acquisitionGeneration,
          reportedOptions: options.current,
          // `current` may name a pick Claude has not run yet.
          reportedModel: claudeReportedModel(session)
        })
      ),
    (settings) => {
      commandSelection = command && adoptClaudeModelCommand(session, command, settings)
    }
  ).catch(() => {})
}

export async function publishClaudeSessionAttempt({
  sessionId,
  session,
  attempt,
  callbacks,
  sessions,
  exits,
  recordPhase,
  snapshotCurrent
}: {
  sessionId: string
  session: ClaudeSession
  attempt: ClaudeAcquisitionAttempt
  callbacks: ClaudeAcquireCallbacks
  sessions: ReadonlyMap<string, ClaudeSession>
  exits: ReadonlyMap<string, ClaudeSessionExit>
  recordPhase: StructuredAgentSessionAcquireInput['recordPhase']
  snapshotCurrent?: () => Promise<void>
}): Promise<void> {
  await withAgentSessionCreatePhase('publish', recordPhase, async () => {
    await snapshotCurrent?.()
    callbacks.publish(session)
    attempt.published = true
    attempt.delivery.flush()
  })
  // Buffered exit delivery can remove the session during publication.
  if (sessions.get(sessionId) !== session) {
    throw (
      exits.get(sessionId)?.error ?? new Error('claude session ended before acquisition returned')
    )
  }
}
