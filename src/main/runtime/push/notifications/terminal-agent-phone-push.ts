// Push agent finish/input alerts and bells from windowless execution hosts using desktop rules. A window already pushes these phones; the phone suppresses its own visible chat.
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  agentPaneWorkspace,
  type AgentPaneChange
} from '../../../agent-hooks/observations/agent-transition-detector'
import type { TerminalSideEffectBatch } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import { buildAgentNotificationId } from '../../../../shared/agent-status/presentation/agent-notification-id'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AgentStatusOrchestrationContext,
  AgentStatusState
} from '../../../../shared/agent-status/contracts/agent-status-types'
import { resolveExplicitTerminalTitleAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import {
  isCoordinatorOnlyNews,
  withApprovalTitle
} from '../../../../shared/orchestration/workers/dispatched-worker-attention'
import {
  isBotSpawnedNewsMuted,
  type BotWorkspacePlace
} from '../../../../shared/bots/bot-spawned-agent-mute'
import { agentTurnNotificationFields } from '../../../../shared/notifications/agent-turn-notification-fields'
import { reserveNotificationCooldown } from '../../../../shared/notifications/notification-burst-cooldown'
import { isNotificationSourceEnabled } from '../../../../shared/notifications/notification-source-gate'
import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../../../shared/notifications/notification-settings-types'
import { buildNotificationOptions } from '../../../ipc/notifications/notification-options'
import type { MobileNotificationDispatchEvent } from './runtime-mobile-notification-controller'
import { TerminalAgentTurnNews } from './terminal-agent-turn-news'
import type { RuntimeClientEventBus } from '../../client/events/runtime-client-event-bus'
import { TerminalHooklessNews, type TerminalHooklessNewsItem } from './terminal-hookless-news'
import type * as limitVerdict from '../../terminal/recovery/terminal-limit-verdict'

export type TerminalAgentWorkspaceLabels = { repoLabel?: string; worktreeLabel?: string }

type PaneNews = {
  source: 'agent-task-complete' | 'terminal-bell'
  worktreeId: string
  paneKey: string
  workspaceExecutionHostId: ExecutionHostId | null
  labels: TerminalAgentWorkspaceLabels
  /** Hook detail; a bell or a title-only finish has none, as the window sends it. */
  row?: AgentStatusIpcPayload
  /** The idle title a title-only finish is worded with. */
  terminalTitle?: string
}

type TurnNews = PaneNews & {
  row: AgentStatusIpcPayload
  limitVerdict?: limitVerdict.TerminalLimitVerdictHandle
}

export type TerminalAgentPhonePushDeps = {
  /** A desktop window owns this host and pushes its phones itself. */
  hasWindow: () => boolean
  readNotificationSettings: () => NotificationSettings | undefined
  /** In-memory only, as the window's: the alert must not wait on a lookup. */
  readWorkspaceLabels: (worktreeId: string, paneKey: string) => TerminalAgentWorkspaceLabels
  isWorkspaceMuted: (worktreeId: string) => boolean
  readBotWorkspacePlace?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => BotWorkspacePlace
  readOrchestration: (paneKey: string) => AgentStatusOrchestrationContext | undefined
  readTerminalTitle: (paneKey: string) => string | null
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  lookupLimitVerdict?: (
    k: limitVerdict.TerminalLimitVerdictKey
  ) => limitVerdict.TerminalLimitVerdictHandle | null
  translate?: (key: string, fallback: string) => string
  dispatch: (event: MobileNotificationDispatchEvent) => void
  /** Title edges and bells reach a window as facts; without one, this lane tells the phones. */
  onClientEvent: RuntimeClientEventBus['on']
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  now: () => number
}

export class TerminalAgentPhonePush {
  // The burst gate the window's fan-out applies, per workspace.
  private readonly recentDispatches = new Map<string, number>()
  private readonly turnNews: TerminalAgentTurnNews<TurnNews>
  private readonly hooklessNews: TerminalHooklessNews

  constructor(private readonly deps: TerminalAgentPhonePushDeps) {
    this.turnNews = new TerminalAgentTurnNews<TurnNews>({
      readHookRow: (paneKey) => deps.readHookRow(paneKey),
      prepare: ({ paneKey, worktreeId, row }) => ({
        source: 'agent-task-complete',
        worktreeId,
        paneKey,
        workspaceExecutionHostId: row.connectionId
          ? getConnectionExecutionHostId(row.connectionId)
          : null,
        labels: this.readLabels(worktreeId, paneKey),
        row,
        limitVerdict:
          deps.lookupLimitVerdict?.({
            executionHostId: row.connectionId
              ? getConnectionExecutionHostId(row.connectionId)
              : null,
            worktreeId,
            paneKey,
            stateStartedAt: row.stateStartedAt,
            turnEndedAt: row.mainAgent?.stateStartedAt ?? row.turnEndedAt
          }) ?? undefined
      }),
      deliver: (news, row) => {
        this.hooklessNews.noteFinish(news.paneKey)
        // The turn's reply can arrive after the finish was decided; same turn, so the same state.
        // A row without one (a /clear's new session) keeps the reply already captured.
        const replied =
          !!row.lastAssistantMessage && row.lastAssistantMessage !== news.row.lastAssistantMessage
        const item = replied ? { ...news, row } : news
        if (item.limitVerdict) {
          void item.limitVerdict
            .awaitVerdict()
            .then(
              (v) =>
                v.disposition === 'deliver' &&
                this.send(item, v, item.limitVerdict!.claimAlertDelivery)
            )
          return
        }
        this.send(item)
      },
      setTimer: (run, delayMs) => deps.setTimer(run, delayMs)
    })
    this.hooklessNews = new TerminalHooklessNews({
      hasHookRow: (paneKey) => deps.readHookRow(paneKey) !== null,
      hasPendingHookFinish: (paneKey) => this.turnNews.hasPending(paneKey),
      completionAlertsEnabled: () => {
        const settings = deps.readNotificationSettings()
        return !settings || isNotificationSourceEnabled(settings, 'agent-task-complete', undefined)
      },
      deliverTitleFinish: (news, title) =>
        this.send(this.hooklessPaneNews('agent-task-complete', news, title)),
      deliverBell: (news) => this.send(this.hooklessPaneNews('terminal-bell', news)),
      readTerminalTitle: (paneKey) => deps.readTerminalTitle(paneKey),
      setTimer: (run, delayMs) => deps.setTimer(run, delayMs),
      now: () => deps.now()
    })
    deps.onClientEvent(
      (event) => {
        if (event.type === 'terminalSideEffects') {
          this.noteTerminalSideEffects(event.batch)
        }
      },
      { consumesTerminalSideEffects: true }
    )
  }

  observe(change: AgentPaneChange): void {
    this.turnNews.observe(change)
    if (change.kind === 'moved' && change.to === 'working') {
      this.hooklessNews.noteWorking(change.paneKey)
    }
  }

  private noteTerminalSideEffects(batch: TerminalSideEffectBatch): void {
    const { worktreeId, paneKey } = batch
    // Replays restore titles only; their edges and bells were told live.
    if (batch.replay || !worktreeId || !paneKey) {
      return
    }
    const { sshHostId } = agentPaneWorkspace(worktreeId, batch.connectionId)
    // A daemon-detected BEL arrives in its own batch after the title's, so seed the pane's live title here.
    const terminalTitle = this.deps.readTerminalTitle(paneKey) ?? undefined
    this.hooklessNews.noteFacts(
      {
        paneKey,
        worktreeId,
        executionHostId: sshHostId,
        ...(terminalTitle ? { terminalTitle } : {})
      },
      batch.facts
    )
  }

  /** A bell or a title-only finish: no hook row, so no hook detail, as the window sends it. */
  private hooklessPaneNews(
    source: PaneNews['source'],
    { paneKey, worktreeId, executionHostId, terminalTitle: itemTitle }: TerminalHooklessNewsItem,
    terminalTitle?: string
  ): PaneNews {
    const title = terminalTitle ?? itemTitle
    return {
      source,
      worktreeId,
      paneKey,
      workspaceExecutionHostId: executionHostId,
      labels: this.readLabels(worktreeId, paneKey),
      ...(title ? { terminalTitle: title } : {})
    }
  }

  private buildRequest(
    news: PaneNews,
    turnState: AgentStatusState | undefined,
    liveTitle: string | null,
    verdict?: limitVerdict.TerminalLimitVerdict
  ): NotificationDispatchRequest {
    const { source, worktreeId, paneKey, row } = news
    const request: NotificationDispatchRequest = {
      source,
      worktreeId,
      paneKey,
      ...news.labels,
      ...(news.terminalTitle ? { terminalTitle: news.terminalTitle } : {})
    }
    if (source === 'terminal-bell') {
      return request
    }
    return {
      ...request,
      ...agentTurnNotificationFields(
        row,
        turnState,
        liveTitle ? resolveExplicitTerminalTitleAgentType(liveTitle) : null
      ),
      ...(verdict?.failure ? { agentFailure: verdict.failure } : {}),
      ...(verdict?.reasonText ? { agentFailureReason: verdict.reasonText } : {})
    }
  }

  private send(
    news: PaneNews,
    verdict?: limitVerdict.TerminalLimitVerdict,
    claim?: () => boolean
  ): void {
    const { source, worktreeId, paneKey, row, workspaceExecutionHostId } = news
    const liveTitle = this.deps.readTerminalTitle(paneKey)
    const turnState = withApprovalTitle(row?.state, liveTitle)
    const readOrchestration = () => this.deps.readOrchestration(paneKey)
    // Recheck window ownership at delivery to avoid duplicating a newly opened window's push.
    if (
      this.deps.hasWindow() ||
      this.deps.isWorkspaceMuted(worktreeId) ||
      isCoordinatorOnlyNews(turnState, readOrchestration) ||
      isBotSpawnedNewsMuted(
        { agentState: turnState, toolName: row?.toolName },
        () =>
          this.deps.readBotWorkspacePlace?.(
            worktreeId,
            workspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID
          ) ?? null,
        readOrchestration
      )
    ) {
      return
    }
    if (claim && !claim()) {
      return
    }
    // The gate, alert kind and wording follow the state the mutes used, as the window's request does.
    const request = this.buildRequest(news, turnState, liveTitle, verdict)
    const { agentState } = request
    const settings = this.deps.readNotificationSettings()
    // The window's own fan-out gates the phone on these same preferences.
    const desktopAllowed = !settings || isNotificationSourceEnabled(settings, source, agentState)
    const now = this.deps.now()
    const burstKey = JSON.stringify([desktopAllowed, source, agentState, worktreeId])
    if (!reserveNotificationCooldown(this.recentDispatches, burstKey, now)) {
      return
    }
    const { title, body } = buildNotificationOptions(request, this.deps.translate)
    const notificationId = row
      ? buildAgentNotificationId({ worktreeId, paneKey, stateStartedAt: row.stateStartedAt })
      : null
    // No attention key: later cooldowns then key on the workspace, as the window's request does.
    this.deps.dispatch({
      type: 'notification',
      ...(workspaceExecutionHostId ? { workspaceExecutionHostId } : {}),
      source,
      title,
      body,
      worktreeId,
      paneKey,
      ...(notificationId ? { notificationId } : {}),
      ...(agentState ? { agentState } : {}),
      emittedAt: now,
      ...(!desktopAllowed ? { desktopAllowed: false } : {})
    })
  }

  private readLabels(worktreeId: string, paneKey: string): TerminalAgentWorkspaceLabels {
    try {
      return this.deps.readWorkspaceLabels(worktreeId, paneKey)
    } catch {
      // A label is presentation: without one the alert still goes out, worded generically.
      return {}
    }
  }
}
