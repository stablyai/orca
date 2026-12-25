import { ClaudeSessionContinuationTracker } from '../../../shared/agent-hook-listener/claude-session-continuation'
import {
  drainAgentHookSpoolAsync,
  type SpoolRecord
} from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { hookRootAnswerDeadline } from '../../../shared/agent-hook-listener/presence/hook-root-attempts'
import { HookServerRuntimeEnv } from './server-runtime-env'
import { claudeAttachRequest, findAttachedClaudeSession } from './server-claude-continuation'
import { endedPresenceOf } from './agent-exit-evidence'
import { AgentHookServerIngestRemote } from './server-ingest-remote'
import { PaneClaudeAgentViews } from './pane-claude-agent-views'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  isServerRow,
  type EnrichedAgentHookEventPayload,
  type HookServerStartOptions,
  type LocalHookAdmission
} from './server-types'
import { respondAfterAgentToolPluginHooks } from '../tool-events/agent-tool-plugin-hooks'
import { clearAgentToolCallInputs } from '../tool-events/agent-tool-input-cache'
import { ClaudePermissionHookHolds } from './claude-permission-hook-hold'

export abstract class AgentHookServerStatusHookLifecycle extends AgentHookServerIngestRemote {
  protected readonly runtimeEnv = new HookServerRuntimeEnv({
    transport: () => ({ port: this.port, token: this.token, env: this.env }),
    statusHooksEnabled: () => this.statusHooksEnabled
  })
  protected readonly claudeContinuations = new ClaudeSessionContinuationTracker()
  protected readonly paneClaudeViews = new PaneClaudeAgentViews(this.state.lastStatusByPaneKey, {
    resolvePaneKey: (paneKey) => this.paneKeyAliases.resolve(paneKey),
    statusForPane: (paneKey) => this.getStatusSnapshotForPane(paneKey),
    statusHooksEnabled: () => this.statusHooksEnabled,
    statusHydrationFailed: () => this.lastStatusRestore.failed
  })
  readonly claudeAgentViews = this.paneClaudeViews.bridge
  protected readonly claudePermissionHooks = new ClaudePermissionHookHolds()
  private statusHookInitialization: Promise<void> | null = null
  private restoredOwnersChecked: Promise<void> = Promise.resolve()

  buildPtyEnv(awaitingHookDecision = false): Record<string, string> {
    return this.runtimeEnv.buildPtyEnv(awaitingHookDecision)
  }

  get endpointFilePath(): string | null {
    return this.runtimeEnv.endpointFilePath
  }

  get lastStatusPath(): string | null {
    return this.statusPersistence.filePath
  }

  protected stopStatusHookLifecycle(): void {
    this.claudeContinuations.requests.clear()
    this.claudeAgentViews.close()
    this.claudePermissionHooks.drain()
    clearAgentToolCallInputs()
  }

  /** Settles once replayed hooks are in and each replayed pane's agent was probed once. */
  whenRestoredOwnersChecked(): Promise<void> {
    return (this.statusHookInitialization ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.restoredOwnersChecked)
  }

  /** Answers a hook post: a worker's PermissionRequest waits for its coordinator's or person's answer;
   *  plugins see only calls status accepted, so a fenced or reused pane's old agent is skipped. */
  protected async respondToHook(
    req: IncomingMessage,
    res: ServerResponse,
    source: AgentHookSource,
    body: unknown,
    admission: LocalHookAdmission | null
  ): Promise<void> {
    const event = admission?.event
    if (event && source === 'claude' && this.claudePermissionHooks.hold(req, res, event)) {
      return
    }
    const owner = admission?.toolCallOwner ?? null
    await respondAfterAgentToolPluginHooks(res, source, body, req.headers, owner)
  }

  claudeSubagentInView(paneKeys: Iterable<string>): boolean {
    return this.paneClaudeViews.subagentInView(paneKeys)
  }

  /** Whether the pane's agent can take typed input now: its process runs and isn't stopped by job
   *  control (Ctrl-Z, then another program in front). A silent idle mod proves neither. */
  async agentAcceptsInput(paneKey: string): Promise<boolean> {
    if ((await this.checkAgentPresence(paneKey)) === 'exited') {
      return false
    }
    const row = this.state.lastStatusByPaneKey.get(this.paneKeyAliases.resolve(paneKey))
    return row?.agentPresence?.suspended !== true && row?.agentPresence?.ended !== true
  }

  protected override commitStatusRowMutation(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    emit = true
  ): boolean {
    if (before && before !== after) {
      this.claudeContinuations.requests.cancel(before.paneKey)
    }
    const committed = super.commitStatusRowMutation(before, after, emit)
    if (
      before &&
      (!after || after.agentPresence?.ended || before.payload.agentType !== after.payload.agentType)
    ) {
      clearAgentToolCallInputs(before.paneKey)
    }
    this.paneClaudeViews.followRow(before, after)
    // An attached Claude reports by OSC 7501 alone, over the row that kept the pane's session.
    const unattached = before?.providerSessionOnly
      ? before
      : before?.attachedFrom && !before.providerSession
        ? this.toRetainedProviderSessionRow(before)
        : null
    if (before && (!after || after.providerSessionOnly)) {
      this.claudeContinuations.requests.cancel(claudeAttachRequest(before.paneKey))
    } else if (
      unattached?.connectionId === null &&
      unattached.payload.agentType === 'claude' &&
      after?.payload.agentType === 'claude' &&
      after.observation?.origin === 'osc'
    ) {
      void this.followClaudeAttach(unattached)
    }
    return committed
  }

  private async followClaudeAttach(previous: EnrichedAgentHookEventPayload): Promise<void> {
    const { paneKey } = previous
    const rows = this.state.lastStatusByPaneKey
    const generation = this.statusHookGeneration
    const providerSession = await findAttachedClaudeSession(
      this.claudeContinuations,
      rows,
      previous,
      () => this.statusHooksEnabled && this.statusHookGeneration === generation,
      async (key) =>
        (await this.terminalPaneLifecycle?.readForegroundCommandLine?.(key, 'claude')) ?? null
    )
    const row = rows.get(paneKey)
    // A row naming another session heard from its own Claude meanwhile.
    const sessionId = row?.providerSession?.id ?? previous.providerSession?.id
    if (
      !providerSession ||
      !row ||
      !isServerRow(row) ||
      row.providerSessionOnly ||
      row.payload.agentType !== 'claude' ||
      row.connectionId !== null ||
      sessionId !== previous.providerSession?.id
    ) {
      return
    }
    // A `done` report leaves the row marked ended by the previous client; this one runs.
    const { agentPresence, ...unowned } = row
    const ended = agentPresence?.ended === true
    // The earlier session lives on in the job, so its own end keeps no resume for the pane.
    this.forgetAgentExit(paneKey)
    const { resumeKept: _kept, ...endedPresence } = endedPresenceOf(previous)
    this.applyNormalizedStatus(
      {
        ...(ended ? unowned : row),
        providerSession,
        // Claude's daemon runs the job; this pane only shows it until its client ends.
        executionHost: 'shared',
        attachedFrom: {
          providerSession: previous.providerSession,
          agentPresence: endedPresence
        },
        isReplay: true,
        hookEventName: undefined,
        hasExplicitPrompt: undefined
      },
      undefined,
      'osc',
      undefined,
      row,
      false,
      false,
      ended
    )
  }

  setStatusHooksEnabled(
    enabled: boolean,
    allowLocalHook?: HookServerStartOptions['allowLocalHook'],
    firstLocalHook?: HookServerStartOptions['firstLocalHook']
  ): void {
    const filterChanged = this.localHooks.allowLocalHook !== allowLocalHook
    this.localHooks.allowLocalHook = allowLocalHook
    this.localHooks.firstLocalHook = firstLocalHook
    if (enabled === this.statusHooksEnabled) {
      if (enabled && this.server && filterChanged) {
        this.activateClaudeHelperObservations()
        this.openCodeSessionBinding.start()
      }
      return
    }
    this.claudeContinuations.requests.clear()
    this.statusHookGeneration += 1
    if (!enabled) {
      clearAgentToolCallInputs()
      this.claudeAgentViews.release()
      this.flushStatusPersistSync()
      this.openCodeSessionBinding.stop()
      this.clearAllAssistantMessageRetries()
      this.clearAllTranscriptPolls()
    }
    this.statusHooksEnabled = enabled
    if (enabled && this.server) {
      void this.initializeStatusHookOwner().catch((error: unknown) => {
        console.error('[agent-hooks] status initialization failed', error)
      })
      this.openCodeSessionBinding.start()
    }
  }

  /** Opens what a `holdIngress` start left closed; set only while it is held. */
  protected heldIngress: (() => Promise<void>) | null = null

  protected initializeStatusHookOwner(): Promise<void> {
    // A held load skips the spool, so it is never shared: the open's own load must be the one that drains it.
    if (this.heldIngress) {
      return this.loadStatusHookOwner()
    }
    this.statusHookInitialization ??= this.loadStatusHookOwner().finally(() => {
      this.statusHookInitialization = null
    })
    return this.statusHookInitialization
  }

  private async loadStatusHookOwner(): Promise<void> {
    const token = this.token
    const statusHookGeneration = this.statusHookGeneration
    if (!this.ownerStateInitialized) {
      // Hydrate before binding so the first live hook sees restored ownership.
      if (this.statusPersistence.filePath) {
        this.hydrateLastStatusFromDisk()
        this.modelWaits.resumeRestoredTurns()
      }
      this.launchAuthority.captureRestored()
      // Held, the offline spool stays unread: draining consumes it, and no undo puts it back.
      if (this.heldIngress) {
        return
      }
      // Drain before binding so replay cannot race live hooks.
      if (this.runtimeEnv.endpointDir) {
        const replayedPaneKeys = new Set<string>()
        // Why: records replay in order, so a per-record allowance would add up across panes.
        const answerBy = hookRootAnswerDeadline()
        await drainAgentHookSpoolAsync({
          endpointDir: this.runtimeEnv.endpointDir,
          getPersistedLaunchTokenHash: (paneKey) =>
            this.launchAuthority.tokenHashes.get(this.paneKeyAliases.resolve(paneKey)),
          ingest: async (record: SpoolRecord) => {
            if (this.token !== token || this.statusHookGeneration !== statusHookGeneration) {
              throw new Error('Status hook spool replay interrupted')
            }
            await this.ingestSpoolRecord(record, answerBy)
            replayedPaneKeys.add(this.paneKeyAliases.resolve(record.paneKey))
          }
        })
        if (this.token !== token || this.statusHookGeneration !== statusHookGeneration) {
          return
        }
        // Replayed owners may have died while Orca was down; probe each pane once.
        this.restoredOwnersChecked = Promise.allSettled(
          [...replayedPaneKeys].map((paneKey) => this.checkAgentPresence(paneKey))
        ).then(() => undefined)
      }
      this.ownerStateInitialized = true
      this.activateClaudeHelperObservations()
    }
  }
}
