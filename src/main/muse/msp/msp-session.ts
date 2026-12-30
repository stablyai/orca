// Owns one live `muse serve` MSP session: handshake, start/resume, dispatch/steer, prompts, subagents, compact, and exit.

import { randomUUID } from 'node:crypto'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import type {
  AgentSessionProviderHandle,
  AgentSessionProviderHandleLink
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  AgentSessionCommandAdmission,
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionCommandRun,
  StructuredAgentSessionLifecycleEvent
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionDispatchInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type {
  StructuredAgentSessionProviderOpenInput,
  StructuredAgentSessionProviderOpenResult
} from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { ProviderProcessCloseOptions } from '../../provider-process/provider-process-close'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import {
  StdioMspConnection,
  type MspConnection,
  type MspConnectionHandlers
} from './msp-connection'
import { museProcessLaunchFromResolved, type MuseMspResolvedLaunch } from './msp-launch'
import { mapMuseSkillsToCommands } from './msp-model-catalog'
import { applyMuseMspOption, buildMuseReportedOptions, museReportAfterPick } from './msp-options'
import { MuseMspSessionApprovalMode } from './msp-session-approval-mode'
import {
  mspSessionEffectiveApprovalMode,
  mspSessionEffectiveModelId,
  type MspModelCatalogEntry
} from './msp-protocol'
import {
  buildMuseSessionOptionsSnapshot,
  compactMuseMspSession,
  dispatchMuseMspTurn,
  interruptMuseMspTurn
} from './msp-session-dispatch'
import { createMuseSessionTranslators, resolveMuseInterruptTurnId } from './msp-session-controls'
import {
  buildMuseSessionOpenResult,
  buildMuseStartWarningRows,
  finalizeMuseMspExit,
  hydrateMuseSubagents,
  initializeAndOpenMuseSession,
  persistMuseResumeCursor,
  routeMuseServerRequest
} from './msp-session-lifecycle'
import type { MuseMspPrompts } from './msp-prompts'
import type { MuseMspSubagents } from './msp-subagents'
import type { MuseMspTimeline } from './msp-timeline'
import { MUSE_MSP_HANDLE_TRANSPORT } from './msp-constants'

export { MUSE_MSP_HANDLE_TRANSPORT } from './msp-constants'

export type MuseMspSessionDeps = {
  openConnection?: (launch: ProviderProcessLaunch, handlers: MspConnectionHandlers) => MspConnection
  onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
  onChildWorkEvidence?: (
    sessionId: string,
    evidence: AgentChildWorkEvidence,
    producer: StructuredAgentSessionAcquireInput['events']
  ) => void
  onWorkCleared?: (sessionId: string) => void
  onSettled?: (input: {
    sessionId: string
    clientMessageId: string
    outcome: AgentSessionDispatchOutcome
  }) => void
  onNameChanged?: (sessionId: string, name: string) => void
  persistResumePoint?: (input: {
    sessionId: string
    fence: number
    handle: AgentSessionProviderHandle
  }) => Promise<void>
  logger: StructuredAgentSessionLogger
}

export class MuseMspSession {
  readonly connection: MspConnection
  lane: JsonlRpcTimelineLane | undefined
  readonly heldSends = new Set<string>()
  private readonly sink: NonNullable<ReturnType<typeof providerTimelineSink>>
  private prompts: MuseMspPrompts = undefined!
  private subagents: MuseMspSubagents = undefined!
  private timeline: MuseMspTimeline = undefined!
  private catalogEntries: MspModelCatalogEntry[] = []
  private currentModel: string | undefined
  /** Muse's own report, never a pick or the catalog's default; `default` once a switch outdates it. */
  private reportedModel = ''
  private currentEffort: string | undefined
  private readonly approval: MuseMspSessionApprovalMode
  private _mspSessionId: string | null = null
  private _viewCursor: string | null = null
  private readonly cursorSaveState = { failing: false }
  private _commands: AgentSessionSlashCommand[] | undefined
  private _openedLink: AgentSessionProviderHandleLink | null = null
  private subagentHydration: 'idle' | 'loading' | 'loaded' | 'failed' = 'idle'
  private requestedClose = false
  private publishedExit = false
  private activeCompactTurn: StructuredAgentSessionCommandRun | null = null
  private readonly pendingTurnItems = new Map<string, string>()
  private readonly preOpenNotifications: { method: string; params: unknown; at: number }[] = []

  constructor(
    readonly input: StructuredAgentSessionAcquireInput,
    readonly generation: string,
    readonly launch: MuseMspResolvedLaunch,
    private readonly deps: MuseMspSessionDeps
  ) {
    const sink = input.events && providerTimelineSink(input.events)
    if (!sink) {
      throw new Error('Muse MSP structured chat requires the shared timeline sink')
    }
    this.sink = sink
    const sessionId = input.identity.sessionId

    const procLaunch = museProcessLaunchFromResolved(launch)
    const handlers: MspConnectionHandlers = {
      onRequest: (method, params) => this.handleServerRequest(method, params),
      onNotification: (method, params) => this.handleNotification(method, params),
      onDiagnostic: (message) => deps.logger.warn(message, { scope: 'muse-msp', sessionId }),
      onExit: (error, { expected, exit }) => this.handleExit(error, expected, exit)
    }
    this.connection = deps.openConnection
      ? deps.openConnection(procLaunch, handlers)
      : new StdioMspConnection(procLaunch, handlers)
    this.approval = new MuseMspSessionApprovalMode(this.connection, launch)
  }

  get mspSessionId(): string | null {
    return this._mspSessionId
  }
  get openedLink(): AgentSessionProviderHandleLink | null {
    return this._openedLink
  }
  get commands(): AgentSessionSlashCommand[] | undefined {
    return this._commands
  }
  get liveTurnId(): string | null {
    return this.lane?.openTurnId ?? null
  }
  get permissionMode(): AgentChatPermissionChoice | undefined {
    return this.approval.current
  }
  requiresPermissionAcquisition = (mode: AgentChatPermissionChoice): boolean =>
    this.approval.requiresAcquisition(mode)
  get permissionReplacementUnverifiable(): boolean {
    return this.subagentHydration === 'failed'
  }
  get hasOpenWork(): boolean {
    return (
      this.liveTurnId !== null ||
      (this.timeline?.activeTurnId ?? null) !== null ||
      this.heldSends.size > 0 ||
      this.prompts?.hasOpen === true ||
      this.subagents?.hasLiveWork === true ||
      this.subagentHydration === 'loading'
    )
  }

  async open(
    options: Pick<
      StructuredAgentSessionProviderOpenInput,
      'signal' | 'permissionMode' | 'onStartingMcpServers'
    >
  ): Promise<StructuredAgentSessionProviderOpenResult> {
    const {
      session: sessionSnapshot,
      viewCursor,
      newConversation,
      resumeNotFound,
      catalog
    } = await initializeAndOpenMuseSession({
      connection: this.connection,
      launch: this.launch,
      signal: options.signal,
      onStartingMcpServers: options.onStartingMcpServers
    })
    if (catalog) {
      this.catalogEntries = catalog.entries
    }

    this._mspSessionId = sessionSnapshot.sessionId
    this._viewCursor = viewCursor
    const runningModel = mspSessionEffectiveModelId(sessionSnapshot) ?? catalog?.activeModelId
    this.reportedModel = runningModel ?? ''
    this.currentModel = runningModel ?? catalog?.defaultModelId
    this.currentEffort = sessionSnapshot.reasoningEffort ?? undefined
    const effectiveApproval = mspSessionEffectiveApprovalMode(sessionSnapshot)
    this.approval.observe(effectiveApproval)

    this.initTranslators(sessionSnapshot.sessionId, catalog?.contextLimits)
    const lane = this.lane!
    for (const queued of this.preOpenNotifications.splice(0)) {
      const events = this.timeline.handleNotification(queued.method, queued.params, queued.at)
      if (events.length > 0) {
        lane.apply(events)
      }
    }
    // Always verify against what Muse actually reported, never assuming launch.approvalMode.
    await this.approval.applyAtStart(sessionSnapshot.sessionId, effectiveApproval, options)
    void this.refreshCommands().catch(() => undefined)
    if (!newConversation) {
      this.subagentHydration = 'loading'
      void hydrateMuseSubagents({
        connection: this.connection,
        mspSessionId: sessionSnapshot.sessionId,
        subagents: this.subagents,
        applyEvents: (events) => lane.apply(events)
      })
        .catch(() => 'failed' as const)
        .then((status) => {
          if (!this.connection.closed) {
            this.subagentHydration = status
            this.deps.onWorkCleared?.(this.input.identity.sessionId)
          }
        })
    }

    const unsaved =
      newConversation && resumeNotFound && this.launch.previous
        ? (await this.launch.mayBeUnsaved?.()) === true
        : false
    const { link, result } = buildMuseSessionOpenResult({
      sessionId: sessionSnapshot.sessionId,
      viewCursor,
      newConversation,
      previous: this.launch.previous,
      unsaved,
      resumeSessionId: this.launch.resumeSessionId,
      fence: this.input.fence,
      model: this.currentModel,
      effort: this.currentEffort,
      catalog,
      linkId: `muse-msp-${randomUUID()}`,
      transport: MUSE_MSP_HANDLE_TRANSPORT
    })
    const warnings = buildMuseStartWarningRows({
      providerSessionId: sessionSnapshot.sessionId,
      priorLosses: this.launch.lossKeys,
      replaced: link.replaces
    })
    if (warnings.length > 0 && !this.connection.closed) {
      lane.apply(warnings)
    }
    this._openedLink = link
    return {
      ...result,
      reportedModel: this.reportedModel,
      startupPermissionMode: this.approval.current ?? 'unconfirmed'
    }
  }

  private initTranslators(mspSessionId: string, contextLimits?: ReadonlyMap<string, number>): void {
    const built = createMuseSessionTranslators({
      orcaSessionId: this.input.identity.sessionId,
      mspSessionId,
      generation: this.generation,
      sink: this.sink,
      connection: this.connection,
      heldSends: this.heldSends,
      pendingTurnItems: this.pendingTurnItems,
      onSettled: this.deps.onSettled,
      onChildWorkEvidence: this.deps.onChildWorkEvidence,
      onNameChanged: this.deps.onNameChanged,
      events: this.input.events,
      logger: this.deps.logger,
      currentModel: this.currentModel,
      contextLimits,
      closeUnexpected: () => void this.close(false).catch(() => undefined),
      onTurnEnded: () => this.persistCursorBestEffort(),
      onModelChanged: (modelId) => {
        this.currentModel = modelId
        this.reportedModel = modelId
        this.publishOptions()
      },
      onEffortChanged: (effort) => {
        this.currentEffort = effort
        this.publishOptions()
      },
      onApprovalModeChanged: (mode) => this.approval.observe(mode),
      onSkillsChanged: () => void this.refreshCommands().catch(() => undefined),
      onViewCursor: (cursor) => {
        this._viewCursor = cursor
      }
    })
    this.lane = built.lane
    this.prompts = built.prompts
    this.subagents = built.subagents
    this.timeline = built.timeline
  }

  async dispatch(input: StructuredAgentSessionDispatchInput): Promise<AgentSessionDispatchOutcome> {
    if (!this._mspSessionId || !this.lane) {
      throw new Error('Muse MSP session is not open')
    }
    return dispatchMuseMspTurn({
      input,
      orcaSessionId: this.input.identity.sessionId,
      mspSessionId: this._mspSessionId,
      connection: this.connection,
      lane: this.lane,
      timeline: this.timeline,
      heldSends: this.heldSends,
      pendingTurnItems: this.pendingTurnItems,
      getCurrentOptions: () => ({
        ...(this.currentModel ? { model: this.currentModel } : {}),
        ...(this.currentEffort ? { effort: this.currentEffort } : {})
      }),
      approval: this.approval,
      applyOption: (key, value, signal) => this.setOption(key, value, signal)
    })
  }

  async compact(command: StructuredAgentSessionCommandRun): Promise<AgentSessionCommandAdmission> {
    if (!this._mspSessionId || !this.lane) {
      throw new Error('Muse MSP session is not open')
    }
    return compactMuseMspSession({
      connection: this.connection,
      lane: this.lane,
      mspSessionId: this._mspSessionId,
      command,
      onActiveChange: (active) => {
        this.activeCompactTurn = active
      }
    })
  }

  async interruptTurn(turnId?: string): Promise<boolean> {
    if (!this._mspSessionId) {
      return false
    }
    const target = resolveMuseInterruptTurnId({
      mspSessionId: this._mspSessionId,
      activeMspTurnId: this.timeline?.activeTurnId ?? null,
      turnId
    })
    if (!target) {
      return false
    }
    const interrupted = await interruptMuseMspTurn(this.connection, this._mspSessionId, target)
    if (!interrupted) {
      return false
    }
    const withdrawn = this.prompts.withdrawForTurn(target, 'turnEnded', true)
    if (withdrawn.length > 0) {
      this.lane?.apply(withdrawn)
    }
    return true
  }

  answerPrompt(input: Parameters<MuseMspPrompts['answer']>[0]): Promise<void> {
    return this.prompts.answer(input)
  }
  dismissPrompt(input: Parameters<MuseMspPrompts['dismiss']>[0]): Promise<void> {
    return this.prompts.dismiss(input)
  }
  stopBackgroundTasks(
    taskIds: readonly string[]
  ): Promise<{ cancelled: boolean; stillRunning?: true }> {
    return this.subagents.stopTasks(taskIds)
  }

  async setOption(
    key: string,
    value: string,
    signal?: AbortSignal
  ): Promise<Readonly<Record<string, string>>> {
    if (!this._mspSessionId) {
      throw new Error('Muse MSP session is not open')
    }
    const reportedBefore = this.reportedModel
    const applied = await applyMuseMspOption({
      connection: this.connection,
      sessionId: this._mspSessionId,
      key,
      value,
      entries: this.catalogEntries,
      signal
    })
    if (key === 'model') {
      this.currentModel = value
      this.reportedModel = museReportAfterPick(this.reportedModel, reportedBefore, value)
      this.timeline.setActiveModel(value)
    } else if (key === 'effort') {
      this.currentEffort = value
    }
    this.publishOptions()
    return applied
  }

  async applyPermissionMode(mode: AgentChatPermissionChoice): Promise<void> {
    if (this._mspSessionId) {
      await this.approval.apply(this._mspSessionId, mode)
    }
  }

  readOptions() {
    return buildMuseSessionOptionsSnapshot({
      model: this.currentModel,
      effort: this.currentEffort,
      entries: this.catalogEntries
    })
  }

  async refreshCommands(): Promise<void> {
    if (!this._mspSessionId || this.connection.closed) {
      return
    }
    const raw = await this.connection.request('skill/list', {
      sessionId: this._mspSessionId,
      workspaceRoot: this.launch.cwd
    })
    this._commands = mapMuseSkillsToCommands(raw)
  }

  async rename(name: string): Promise<void> {
    if (this._mspSessionId && !this.connection.closed) {
      await this.connection.command('session/rename', { sessionId: this._mspSessionId, name })
    }
  }

  async close(
    expected = true,
    options?: ProviderProcessCloseOptions
  ): Promise<ProviderProcessExit | null> {
    this.requestedClose ||= expected
    if (this._mspSessionId && !this.connection.closed) {
      await this.connection
        .command('session/leave', { sessionId: this._mspSessionId }, { timeoutMs: 2_000 })
        .catch(() => undefined)
    }
    return this.connection.close(expected, options)
  }

  private handleServerRequest(method: string, params: unknown): Record<string, unknown> {
    return routeMuseServerRequest({
      method,
      params,
      prompts: this.prompts,
      threadId: this._mspSessionId ?? this.input.identity.sessionId,
      liveTurnId: this.timeline?.activeTurnId ?? null,
      applyEvents: (events) => this.lane?.apply(events)
    })
  }

  private handleNotification(method: string, params: unknown): void {
    const at = Date.now()
    if (!this.timeline || !this.lane) {
      if (this.preOpenNotifications.length < 256) {
        this.preOpenNotifications.push({ method, params, at })
      }
      return
    }
    const events = this.timeline.handleNotification(method, params, at)
    if (events.length > 0) {
      this.lane.apply(events)
    }
  }

  private publishOptions(): void {
    if (this.requestedClose || this.connection.closed) {
      return
    }
    this.deps.onLifecycle({
      type: 'options-reported',
      sessionId: this.input.identity.sessionId,
      fence: this.input.fence,
      acquisitionGeneration: this.generation,
      reportedOptions: buildMuseReportedOptions({
        model: this.currentModel,
        effort: this.currentEffort
      }),
      reportedModel: this.reportedModel
    })
  }

  private persistCursorBestEffort(): void {
    if (!this._mspSessionId || !this._viewCursor || !this.deps.persistResumePoint) {
      return
    }
    this._openedLink = persistMuseResumeCursor({
      sessionId: this.input.identity.sessionId,
      mspSessionId: this._mspSessionId,
      viewCursor: this._viewCursor,
      fence: this.input.fence,
      linkId: `muse-msp-${randomUUID()}`,
      transport: MUSE_MSP_HANDLE_TRANSPORT,
      persistResumePoint: this.deps.persistResumePoint,
      logger: this.deps.logger,
      saveState: this.cursorSaveState
    })
  }

  private handleExit(error: Error, expected: boolean, _exit: ProviderProcessExit): void {
    if (this.publishedExit) {
      return
    }
    this.publishedExit = true
    const recovered = this.timeline?.todos.release()
    if (recovered?.length) {
      this.lane?.apply(recovered)
    }
    finalizeMuseMspExit({
      error,
      expected,
      requestedClose: this.requestedClose,
      at: Date.now(),
      sessionId: this.input.identity.sessionId,
      fence: this.input.fence,
      generation: this.generation,
      lane: this.lane,
      prompts: this.prompts,
      subagents: this.subagents,
      activeCompactTurn: this.activeCompactTurn,
      clearActiveCompactTurn: () => {
        this.activeCompactTurn = null
      },
      onLifecycle: this.deps.onLifecycle
    })
  }
}
