import { randomUUID } from 'node:crypto'
import { errorMessage } from '#shared/errors/error-message'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionThreadGoalChange } from '#shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkStopAcknowledgement } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult
} from '#shared/agent-session/options/protocol/agent-session-mcp'
import type { AgentSessionPromptResponse } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import type { ProviderProcessCloseOptions } from '../../../provider-process/provider-process-close'
import type { ProviderTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionChildWorkProducer } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-subagent-rows'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AgentSessionCancelOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import type {
  AgentSessionCommandAdmission,
  AgentSessionDispatchOutcome,
  StructuredAgentSessionCommandRun,
  StructuredAgentSessionLifecycleEvent
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionDispatchInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type {
  StructuredAgentSessionProviderOpenInput,
  StructuredAgentSessionProviderOpenResult
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { createZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection'
import type {
  ZcodeAppServerConnection,
  ZcodeAppServerExit
} from '../../app-server/zcode-app-server-connection-types'
import { manageZcodeMcp } from '../catalog/zcode-mcp'
import { parseZcodeSlashCommands } from '../catalog/zcode-at-rest-commands'
import {
  pushZcodeAccountConfig,
  readZcodeChatCredentials,
  type ZcodePlanCredentials
} from '../credentials/zcode-account-config-push'
import { ZCODE_PROVIDER_TRANSPORT } from '../launch/zcode-structured-agent-definition'
import type { ZcodeStructuredResolvedLaunch } from '../launch/zcode-structured-launch-resolution'
import {
  resolveZcodeStartupPermissionMode,
  ZcodeModeWriteQueue
} from '../options/zcode-mode-write-queue'
import { ZcodeStructuredOptions } from '../options/zcode-structured-options'
import { ZcodeStructuredPrompts } from '../prompts/zcode-structured-prompts'
import {
  createZcodeStructuredLane,
  type ZcodeStructuredLane
} from '../timeline/zcode-structured-lane'
import {
  finishZcodeSessionExit,
  handleZcodeNotification,
  handleZcodeServerRequest,
  refreshZcodeSubagentsAndChildren,
  type ZcodeSessionProtocolContext
} from './zcode-structured-session-protocol'
import { dispatchZcodeTurn, rejectedZcodeDispatch } from '../turns/zcode-structured-turn-dispatch'
import {
  changeZcodeThreadGoal,
  openZcodeProviderSession,
  stopZcodeBackgroundTasks
} from './zcode-structured-session-commands'

const OPEN_TIMEOUT_MS = 30_000
const OPTION_TIMEOUT_MS = 15_000

export type ZcodeSessionDeps = {
  sink: ProviderTimelineSink
  eventSink: StructuredAgentSessionChildWorkProducer
  logger?: StructuredAgentSessionLogger
  onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
  onChildWorkEvidence: (
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer
  ) => void
  onDispatchSettledLate: (input: {
    sessionId: string
    clientMessageId: string
    providerIdentity: { provider: 'zcode'; sessionId: string; uuid: string }
  }) => void
  openConnection?: typeof createZcodeAppServerConnection
}

export class ZcodeStructuredSession {
  readonly connection: ZcodeAppServerConnection
  readonly options = new ZcodeStructuredOptions()
  private lane: ZcodeStructuredLane | null = null
  private prompts: ZcodeStructuredPrompts | null = null
  private credentials: ZcodePlanCredentials | null = null
  private credentialsLoaded = false
  private readonly earlyRequests: { method: string; params: unknown; id: number | string }[] = []
  private _providerSessionId: string | null = null
  private _commands: AgentSessionSlashCommand[] | undefined
  private _rootExited = false
  private _closing = false
  private _acceptingPrompts = true
  private activeCompactCommand: StructuredAgentSessionCommandRun | null = null
  private subagentRefreshInFlight: Promise<void> | null = null
  private readonly modeWrites = new ZcodeModeWriteQueue({
    isOpen: () =>
      Boolean(this._providerSessionId && this.lane && !this._rootExited && !this._closing),
    runningPermissionMode: () => this.runningPermissionMode,
    writeOption: (key, value, timeoutMs, signal) =>
      this.writeAndReportOption(key, value, timeoutMs, signal)
  })

  constructor(
    readonly sessionId: string,
    readonly fence: number,
    readonly generation: string,
    readonly launch: ZcodeStructuredResolvedLaunch,
    private readonly deps: ZcodeSessionDeps
  ) {
    const connect = deps.openConnection ?? createZcodeAppServerConnection
    this.connection = connect(
      {
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        env: launch.env,
        envToDelete: launch.envToDelete
      },
      {
        onNotification: (method, params) => this.handleNotification(method, params),
        onRequest: (method, params, id) => this.handleServerRequest(method, params, id),
        onExit: (error, facts) => this.handleExit(error, facts)
      }
    )
  }

  get providerSessionId(): string | null {
    return this._providerSessionId
  }

  get rootExited(): boolean {
    return this._rootExited
  }

  get commands(): AgentSessionSlashCommand[] | undefined {
    return this._commands
  }

  get openTurnId(): string | null {
    return this.lane?.openTurnId ?? null
  }

  get openPromptCount(): number {
    return this.prompts?.size ?? 0
  }

  get runningPermissionMode(): AgentChatPermissionChoice | undefined {
    const mode = this.options.modes.effectivePermissionMode
    return isAgentChatPermissionMode(mode) ? mode : undefined
  }

  async open(
    input: StructuredAgentSessionProviderOpenInput
  ): Promise<StructuredAgentSessionProviderOpenResult> {
    await this.connection.spawned
    this.credentials = await readZcodeChatCredentials(this.launch.env, {
      ...(this.launch.preferredSite ? { preferredSite: this.launch.preferredSite } : {}),
      ...(this.launch.appVersion ? { appVersion: this.launch.appVersion } : {})
    })
    this.credentialsLoaded = true
    for (const req of this.earlyRequests.splice(0)) {
      this.handleServerRequest(req.method, req.params, req.id)
    }

    if (this.launch.runtimeKind === 'desktop-bundle') {
      await pushZcodeAccountConfig(this.connection, this.credentials, input.signal)
    }

    const pickedPermission = input.permissionMode?.() ?? this.launch.permissionMode
    const { snapshot, providerSessionId, newConversation } = await openZcodeProviderSession({
      connection: this.connection,
      launch: this.launch,
      options: this.options,
      fallbackSessionId: this.sessionId,
      pickedPermission,
      onStartingMcpServers: input.onStartingMcpServers,
      signal: input.signal
    })
    this._providerSessionId = providerSessionId

    this._commands = parseZcodeSlashCommands(snapshot?.slashCommands)

    this.lane = createZcodeStructuredLane({
      sink: this.deps.sink,
      sessionId: this.sessionId,
      generation: this.generation,
      providerSessionId,
      onChildWorkEvidence: (evidence) =>
        this.deps.onChildWorkEvidence(this.sessionId, [evidence], this.deps.eventSink)
    })

    this.prompts = new ZcodeStructuredPrompts({
      providerSessionId: () => this._providerSessionId ?? providerSessionId,
      applyEvent: (event, onPublished) => this.lane!.apply(event, onPublished),
      isRequestRow: (itemId, requestKey) => this.lane!.isRequestRow(itemId, requestKey),
      admits: () => this._acceptingPrompts && !this._closing && !this._rootExited,
      respond: (frameId, reply) => this.connection.respond(frameId, reply),
      onSubagentWaitingChanged: (origin, waiting) => {
        this.lane?.subagents.observePromptWaiting(origin, waiting, Date.now())
      }
    })

    await this.connection.request(
      'session/subscribe',
      { sessionId: providerSessionId, deliveryKind: 'desktop-continuous' },
      { timeoutMs: OPEN_TIMEOUT_MS, signal: input.signal }
    )

    const startupPermissionMode = resolveZcodeStartupPermissionMode(
      this.launch.permissionMode,
      pickedPermission,
      this.runningPermissionMode
    )

    const initialUsage = this.lane.translator.contextUsageFromSnapshot(snapshot, Date.now())
    if (initialUsage.length > 0) {
      this.lane.applyAll(initialUsage)
    }

    if (!newConversation) {
      void this.refreshSubagentsAndChildren()
    }

    const linkOrigin = this.launch.forkedFromSessionId
      ? ('forked' as const)
      : newConversation
        ? ('created' as const)
        : ('resumed' as const)

    return {
      newConversation,
      link: {
        linkId: randomUUID(),
        mintedAtFence: this.fence,
        handle: {
          transport: ZCODE_PROVIDER_TRANSPORT,
          agent: 'zcode',
          nativeId: providerSessionId
        },
        origin: linkOrigin,
        observedAt: Date.now()
      },
      reportedOptions: this.options.reportedOptions(),
      ...(this.options.catalogListing() ? { catalogListing: this.options.catalogListing() } : {}),
      startupPermissionMode
    }
  }

  async dispatch(input: StructuredAgentSessionDispatchInput): Promise<AgentSessionDispatchOutcome> {
    const providerSessionId = this._providerSessionId
    if (!providerSessionId || !this.lane || this._rootExited || this._closing) {
      return rejectedZcodeDispatch('ZCode session is not open')
    }
    return dispatchZcodeTurn({
      connection: this.connection,
      providerSessionId,
      workspacePath: this.launch.cwd,
      options: this.options,
      lane: this.lane,
      dispatch: input,
      awaitPermissionMode: (signal) => this.modeWrites.waitForTurn(OPTION_TIMEOUT_MS, signal),
      writeInteractionMode: (mode, signal) =>
        this.modeWrites.enqueue(
          () =>
            this.options.writeOption(
              this.connection,
              providerSessionId,
              'interactionMode',
              mode,
              OPTION_TIMEOUT_MS,
              signal
            ),
          signal
        )
    })
  }

  async compact(command: StructuredAgentSessionCommandRun): Promise<AgentSessionCommandAdmission> {
    if (!this._providerSessionId || !this.lane) {
      return rejectedZcodeDispatch('ZCode session is not open')
    }
    this.activeCompactCommand = command
    this.lane.beginCommand(command)
    try {
      await this.connection.request(
        'session/compact',
        {
          sessionId: this._providerSessionId,
          ...(command.instructions ? { instructions: command.instructions } : {})
        },
        { timeoutMs: OPEN_TIMEOUT_MS }
      )
      return { state: 'accepted', providerIdentity: null }
    } catch (error) {
      this.lane.forgetCommand(command.turnId)
      this.activeCompactCommand = null
      return rejectedZcodeDispatch(errorMessage(error))
    }
  }

  async changeThreadGoal(
    change: AgentSessionThreadGoalChange,
    signal?: AbortSignal
  ): Promise<{ ok: true } | { ok: false; rejected: string }> {
    if (!this._providerSessionId || !this.lane) {
      return { ok: false, rejected: 'ZCode session is not open' }
    }
    return changeZcodeThreadGoal({
      connection: this.connection,
      providerSessionId: this._providerSessionId,
      lane: this.lane,
      change,
      signal
    })
  }

  async cancelTurn(): Promise<AgentSessionCancelOutcome> {
    if (!this._providerSessionId || this._rootExited) {
      return { cancelled: false }
    }
    this._acceptingPrompts = false
    this.prompts?.withdrawAll('turnEnded')
    try {
      const results = await Promise.allSettled([
        this.connection.request(
          'session/stop',
          { sessionId: this._providerSessionId },
          { timeoutMs: 10_000 }
        ),
        this.connection.request(
          'v4/command',
          {
            workspace: {
              workspaceKey: `local:${this.launch.cwd}`,
              workspacePath: this.launch.cwd
            },
            commandId: randomUUID(),
            clientId: 'orca',
            sessionId: this._providerSessionId,
            type: 'stop',
            issuedAt: Date.now(),
            payload: {}
          },
          { timeoutMs: 10_000 }
        )
      ])
      return { cancelled: results.some((r) => r.status === 'fulfilled') }
    } catch {
      return { cancelled: false }
    } finally {
      this._acceptingPrompts = true
    }
  }

  async stopBackgroundTasks(
    taskIds: readonly string[],
    acknowledge?: (acknowledgement: AgentChildWorkStopAcknowledgement) => void
  ): Promise<{ cancelled: boolean; stillRunning?: true }> {
    if (!this._providerSessionId || !this.lane) {
      return { cancelled: false }
    }
    return stopZcodeBackgroundTasks({
      connection: this.connection,
      providerSessionId: this._providerSessionId,
      lane: this.lane,
      taskIds,
      acknowledge,
      onCancelled: () => {
        void this.refreshSubagentsAndChildren()
      }
    })
  }

  async setOption(
    key: string,
    value: string,
    signal?: AbortSignal
  ): Promise<Readonly<Record<string, string>>> {
    if (!this._providerSessionId) {
      throw new Error('ZCode session is not open')
    }
    return this.modeWrites.writeOption(key, value, OPTION_TIMEOUT_MS, signal)
  }

  applyPermissionMode(mode: AgentChatPermissionChoice): Promise<void> {
    return this.modeWrites.applyPermissionMode(mode, OPTION_TIMEOUT_MS)
  }

  private async writeAndReportOption(
    key: string,
    value: string,
    timeoutMs: number | null,
    signal?: AbortSignal
  ): Promise<Readonly<Record<string, string>>> {
    if (!this._providerSessionId) {
      throw new Error('ZCode session is not open')
    }
    const updated = await this.options.writeOption(
      this.connection,
      this._providerSessionId,
      key,
      value,
      timeoutMs,
      signal
    )
    this.deps.onLifecycle({
      type: 'options-reported',
      sessionId: this.sessionId,
      fence: this.fence,
      acquisitionGeneration: this.generation,
      reportedOptions: this.options.reportedOptions(),
      ...(this.options.catalogListing() ? { catalogListing: this.options.catalogListing() } : {})
    })
    return updated
  }

  async answerPrompt(input: {
    itemId: string
    kind: 'approval' | 'question'
    response: AgentSessionPromptResponse
    commit: () => Promise<void>
    handedOff?: (itemIds: readonly string[]) => void
  }): Promise<void> {
    if (!this.prompts) {
      throw new Error('ZCode session prompts not initialized')
    }
    await this.prompts.answer(input)
  }

  async dismissPrompt(input: {
    itemId: string
    answer: boolean
    commit: () => Promise<void>
  }): Promise<void> {
    if (!this.prompts) {
      throw new Error('ZCode session prompts not initialized')
    }
    await this.prompts.dismiss(input)
  }

  async manageMcp(operation: AgentSessionMcpOperation): Promise<AgentSessionMcpResult> {
    return manageZcodeMcp(this.connection, this.launch.cwd, operation, this.launch.mcpServers)
  }

  async close(options?: ProviderProcessCloseOptions): Promise<boolean> {
    this._closing = true
    this._acceptingPrompts = false
    this.prompts?.withdrawAll('agentEnded')
    if (this._providerSessionId && !this.connection.closed) {
      await this.connection
        .request('session/close', { sessionId: this._providerSessionId }, { timeoutMs: 2_000 })
        .catch(() => {})
    }
    this.lane?.flush()
    this.lane?.subagents.noteSessionEnded(Date.now())
    this.lane?.dispose()
    const exited = await this.connection.close(options)
    await this.launch.release?.()
    return exited
  }

  async forceClose(): Promise<boolean> {
    this._closing = true
    this._acceptingPrompts = false
    this.prompts?.withdrawAll('agentEnded')
    this.lane?.flush()
    this.lane?.subagents.noteSessionEnded(Date.now())
    this.lane?.dispose()
    const exited = await this.connection.forceClose()
    await this.launch.release?.()
    return exited
  }

  private protocolContext(): ZcodeSessionProtocolContext {
    return {
      sessionId: this.sessionId,
      fence: this.fence,
      generation: this.generation,
      launch: this.launch,
      connection: this.connection,
      options: this.options,
      logger: this.deps.logger,
      getLane: () => this.lane,
      getPrompts: () => this.prompts,
      getCredentials: () => this.credentials,
      getProviderSessionId: () => this._providerSessionId,
      isClosedOrExited: () => this._closing || this._rootExited,
      clearActiveCompact: () => {
        this.activeCompactCommand = null
      },
      getActiveCompact: () => this.activeCompactCommand,
      onLifecycle: this.deps.onLifecycle,
      onDispatchSettledLate: this.deps.onDispatchSettledLate,
      refreshSubagents: () => this.refreshSubagentsAndChildren()
    }
  }

  private handleServerRequest(method: string, params: unknown, id: number | string): void {
    if (!this.credentialsLoaded) {
      this.earlyRequests.push({ method, params, id })
      return
    }
    handleZcodeServerRequest(this.protocolContext(), method, params, id)
  }

  private handleNotification(method: string, params: unknown): void {
    handleZcodeNotification(this.protocolContext(), method, params)
  }

  private refreshSubagentsAndChildren(): Promise<void> {
    if (this.subagentRefreshInFlight) {
      return this.subagentRefreshInFlight
    }
    let task!: Promise<void>
    task = refreshZcodeSubagentsAndChildren(this.protocolContext()).finally(() => {
      if (this.subagentRefreshInFlight === task) {
        this.subagentRefreshInFlight = null
      }
    })
    this.subagentRefreshInFlight = task
    return task
  }

  private handleExit(error: Error, facts: ZcodeAppServerExit): void {
    this._rootExited = true
    this._acceptingPrompts = false
    finishZcodeSessionExit(this.protocolContext(), error, facts)
  }
}
