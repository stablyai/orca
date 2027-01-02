import { requireSessionHandoffComplete } from '../bots/workspaces/bot-home-replacement-finalization'
import type { BotItemsHost } from '../bots/items/bot-items-runtime'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  installLeaveLines,
  leaveLines,
  type LeaveLinesCloud
} from './external-conversation-leave-lines'
import { leaveLineReplyId } from './external-conversation-leave-line-rows'
import { localLeaveLineJournalDeps } from './local-connector-replies'
import { setConnectorClaimSource } from '../native-chat/agent-session-wire/recovery/structured-agent-session-connector-claims'
import type { AgentTransitionDetector } from '../agent-hooks/observations/agent-transition-detector'
import type { ChatHostRuntime } from '../runtime/session-tabs/chat/structured-chat-host-contract'
import type { RuntimeEvents } from '../runtime/events/runtime-events-contract'
import { createRuntimePlaceNamer, type LarkPlaceNameResolver } from './external-conversation-place'
import type { ConnectorRefResolver } from '../connector-cloud/connector-ref-resolution'
import type { Bot } from '#shared/bot-types'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { SlackMirror } from './slack-mirror'
import { connectorTurnImages } from './connector-turn-images'
import type { SlackMirrorCloud } from './slack-mirror-cloud'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import { orchestrationDbClassLoading } from '../runtime/orchestration/db/orchestration-db-class'
import {
  findLinkForSession,
  findLinksForSession,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import { markThreadSeen } from './external-conversation-link-writes'
import { savedSlackLeave } from './connector-acknowledgement'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { UnlinkedConversation } from './external-conversation-host'
import { conversationReplyFill, journalAskedByOwner } from './external-conversation-reply-fill'
import { usageLimitReplyPause } from './external-conversation-reply-pause'
import { liveEmptyTurnRetry } from './external-conversation-reply-empty-retry'
import { ConnectorReplyRecovery } from './external-conversation-reply-recovery'
import {
  endRestartCutTurns,
  heldTurnEnds,
  restoreSlackPause
} from './external-conversation-restart-cuts'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { threadActsFor } from '#shared/bots/access/bot-acts-for'
import {
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../bots/access/bot-conversation-acts-for'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import {
  CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE,
  type ConnectorCloudFeature
} from '#shared/connector-cloud-features'
import { ownsHostReadMarks } from '../bots/team-share/teammate-rules'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { runtimeChatHost } from './external-conversation-chat'
import { installConnectorPostNotes } from './connector-post-note'
import { wakeReplyDrainers } from './connector-replies-filled'
import { LocalTurnReplyQueue, type EnqueueLocalTurnReply } from './local-turn-reply-queue'
import type { RuntimeOrchestrationPart } from '../runtime/orchestration/runtime-orchestration-part'

/** The seam is local and subscribes to nothing until watched, so it lives for the process, built on first use. */
export function installExternalConversations(
  store:
    | (ExternalConversationLinkStore & {
        getBots: () => readonly Bot[]
        flushPendingOrThrowAsync: RuntimeStore['flushPendingOrThrowAsync']
      })
    | null,
  runtime: ChatHostRuntime & {
    parts: {
      commands: BotConversationActsForSources['parts']['commands']
      bots: {
        onConversationLinked?: () => void
        onConversationUnlinked?: (dropped: UnlinkedConversation) => void
        getConnectorCloud?: () =>
          | (SlackMirrorCloud & {
              refResolver(): ConnectorRefResolver | null
              orcaAccountName(): string
              repliesFilled(): void
              reply: LeaveLinesCloud['reply']
            })
          | null
        telegramHost?: { repliesFilled(): void } | null
        larkHost?: { repliesFilled(): void; placeNames?: { resolve: LarkPlaceNameResolver } } | null
        chatAppHostLifecycle?: { repliesFilled(): void } | null
        botItems?: Partial<Pick<BotItemsHost, 'eachCardDrain'>>
      }
      orchestration: Pick<
        RuntimeOrchestrationPart,
        'getOrchestrationDb' | 'getExistingOrchestrationDb'
      >
      agents: { agentTransitions: Pick<AgentTransitionDetector, 'latestRow' | 'subscribe'> }
      events: Pick<RuntimeEvents, 'onWorktreeLifecycle'>
      chats: {
        /** Settles once this start continued what the last run cut, naming what it did not. */
        structuredAgentSessionLaunchContinuation: {
          continued: Promise<{ cutByLastRun: ReadonlySet<string> }>
        }
      }
    }
  }
): {
  current(): ExternalConversationSeam | null
  /** Posts the owner's Orca-typed messages to their bot chats' Slack threads; lives with the seam. */
  slackMirror(): SlackMirror | null
  /** A bot thread in this chat is no longer new, on every client; a teammate's read leaves it (teammate-rules.ts, rule 6). */
  threadSeen(sessionId: string, reader: RpcCallerScope | undefined): void
} {
  if (!store) {
    return { current: () => null, slackMirror: () => null, threadSeen: () => {} }
  }
  installConnectorPostNotes(store)
  let seam: ExternalConversationSeam | null = null
  let mirror: SlackMirror | null = null
  const linked = () => runtime.parts.bots.onConversationLinked?.()
  const current = (): ExternalConversationSeam => {
    if (seam) {
      return seam
    }
    const made = (signal: AbortSignal) =>
      new SlackMirror({
        store,
        cloud: () => runtime.parts.bots.getConnectorCloud?.() ?? null,
        orcaName: () => runtime.parts.bots.getConnectorCloud?.()?.orcaAccountName() ?? '',
        botSetting: (botId) => store.getBots().find((bot) => bot.id === botId)?.slackMirror,
        readMessage: async (sessionId, itemId) => {
          const reads = await getStructuredAgentSessionHost()?.journalReads(sessionId)
          const item = await reads?.item(itemId)
          return item?.body.kind === 'message' ? item.body : null
        },
        emitTurnEnd: (event) => seam?.tellTurnEnd(event) ?? false,
        onLinked: linked,
        signal
      })
    let replyOutbox: ReturnType<typeof connectorReplyOutbox> | null = null
    const flush = () =>
      store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    const lines = leaveLines({
      store,
      cloud: () => runtime.parts.bots.getConnectorCloud?.() ?? null,
      ...localLeaveLineJournalDeps(
        () => runtime.parts.chatHost.ensureStructuredAgentSessionHost(),
        () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null,
        () => wakeReplyDrainers(runtime),
        leaveLineReplyId
      ),
      flush
    })
    installLeaveLines(lines)
    const restartCuts = heldTurnEnds(() => seam)
    seam = new ExternalConversationSeam({
      slackMirror: () => mirror,
      flush,
      repliesFilled: () => wakeReplyDrainers(runtime),
      watched: () => {
        mirror?.flushHeld()
        restartCuts.flush()
        replyOutbox?.flushLocalTurnReplies()
        // Lines a quit or a reset cut short; a turn still running posts its own as it ends.
        lines.resume((link) => seam?.replyTarget(link.paneKey)?.turnId ?? null)
      },
      replyFill: () => replyOutbox?.fill ?? null,
      flushSlackHolds: () => replyOutbox?.flushSlackHolds(),
      slackNotice: (id, turn, hooks) =>
        replyOutbox?.slackNotice(id, turn, hooks) ?? Promise.resolve('unavailable'),
      enqueueLocalTurnReply: (event, mode) =>
        replyOutbox?.enqueueLocalTurnReply(event, mode) ?? false,
      unwatchedChatHost: runtimeChatHost(runtime),
      replyAdmitted: (sessionId) => replyOutbox?.admitted(sessionId),
      store,
      receipts: new DeliveryReceipts(
        () => runtime.parts.orchestration.getOrchestrationDb(),
        orchestrationDbClassLoading
      ),
      onWorkspaceRemoved: (listener) =>
        runtime.parts.events.onWorktreeLifecycle((event) => {
          if (event.kind === 'removed') {
            listener(event.worktreeId)
          }
        }),
      readHookRow: (paneKey) => runtime.parts.agents.agentTransitions.latestRow(paneKey),
      onAgentPaneChange: (listener) => runtime.parts.agents.agentTransitions.subscribe(listener),
      onLinked: () => runtime.parts.bots.onConversationLinked?.(),
      onUnlinked: (dropped) => runtime.parts.bots.onConversationUnlinked?.(dropped),
      onTurnEndSettled: (id) =>
        runtime.parts.bots.botItems?.eachCardDrain?.((drain) => drain.onConversationSettled(id)),
      chatHost: getStructuredAgentSessionHost,
      askerImages: connectorTurnImages({
        cloud: () => runtime.parts.bots.getConnectorCloud?.() ?? null
      }),
      namePlace: createRuntimePlaceNamer(runtime),
      // Keyed by the chat's /clear root, as it was recorded.
      actsForOf: (sessionId) => {
        const recorded = readBotConversationActsFor(
          runtime,
          isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
        )
        return recorded && threadActsFor(recorded.actsFor)
      },
      freesGoneChats: () =>
        runtime.parts.bots
          .getConnectorCloud?.()
          ?.cloudFeatures()
          ?.has('threads.owner' satisfies ConnectorCloudFeature) === true,
      promptsAudience: () =>
        runtime.parts.bots
          .getConnectorCloud?.()
          ?.cloudFeatures()
          ?.has(CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE) === true
    })
    mirror = made(seam.signal)
    replyOutbox = connectorReplyOutbox(store, runtime, seam.signal, restartCuts.tell)
    endRestartCutTurns(
      store,
      runtime.parts.chats.structuredAgentSessionLaunchContinuation,
      seam.signal,
      restartCuts.tell
    )
    return seam
  }
  return {
    current,
    slackMirror: () => (current(), mirror),
    threadSeen: (sessionId, reader) => {
      if (ownsHostReadMarks(reader) && markThreadSeen(store, sessionId)) {
        runtime.parts.bots.onConversationLinked?.()
      }
    }
  }
}

/** The reply outbox's fill, boot recovery and watch, for one enabled seam. */
function connectorReplyOutbox(
  store: ExternalConversationLinkStore & { getBots?: () => readonly Bot[] },
  runtime: {
    parts: {
      bots: {
        getConnectorCloud?: () => { repliesFilled(): void } | null
        telegramHost?: { repliesFilled(): void } | null
        larkHost?: { repliesFilled(): void; placeNames?: { resolve: LarkPlaceNameResolver } } | null
        chatAppHostLifecycle?: { repliesFilled(): void } | null
      }
      chats: { structuredAgentSessionLaunchContinuation: { continued: Promise<unknown> } }
    }
  },
  signal: AbortSignal,
  tell: Parameters<typeof restoreSlackPause>[1]
) {
  const journal = () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null
  const filled = () => wakeReplyDrainers(runtime)
  const localTurnReplies = new LocalTurnReplyQueue({ journal, onSaved: filled })
  const usageLimitDisposition = async (sessionId: string, turnItemId: string) =>
    getStructuredAgentSessionHost()?.usageLimitContinue.disposition(sessionId, turnItemId)
  const pendingReplyTurn = async (id: string, turn: string) =>
    getStructuredAgentSessionHost()?.usageLimitContinue.pendingReplyTurn(id, turn)
  const { retry, settleWith } = liveEmptyTurnRetry(
    journal,
    getStructuredAgentSessionHost,
    signal,
    (sessionId) => {
      for (const bot of store.getBots?.() ?? []) {
        requireSessionHandoffComplete(bot, sessionId)
      }
    }
  )
  const fill = conversationReplyFill(
    journal,
    filled,
    usageLimitReplyPause(journal, pendingReplyTurn, async (sessionId) => {
      const shown = await getStructuredAgentSessionHost()?.readUsageLimitContinue(sessionId)
      return shown?.state === 'scheduled' ? (shown.continueAt ?? shown.resetsAt) : undefined
    }),
    journalAskedByOwner(async (id) => getStructuredAgentSessionHost()?.journalReads(id)),
    retry,
    ({ externalId }, turn) => savedSlackLeave(store, externalId, turn)
  )
  const recovery = new ConnectorReplyRecovery({
    journal,
    chat: getStructuredAgentSessionHost,
    hasSession: (id) => getStructuredAgentSessionHost()?.deps.store.getConversation(id) != null,
    isBot: (id) => findLinksForSession(store, id).some(({ link }) => Boolean(link.bot)),
    agentOf: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.provider ??
      findLinkForSession(store, sessionId)?.link.agent ??
      '',
    fillTurn: fill,
    filled,
    usageLimitDisposition,
    restorePause: restoreSlackPause(store, tell, signal),
    retrySending: retry.sending,
    // This start's own continuations of restart cuts claim first; whatever they left closes then.
    continuationsSettled: runtime.parts.chats.structuredAgentSessionLaunchContinuation.continued
  })
  settleWith(recovery)
  setConnectorClaimSource((sessionId, cut) => recovery.claimFor(sessionId, cut, store))
  let unwatchStatus: (() => void) | undefined
  let unwatchPauses: (() => void) | undefined
  const boot = () => {
    recovery.dispose()
    unwatchStatus?.()
    unwatchPauses?.()
    const host = getStructuredAgentSessionHost()
    // A setting change or a never-loaded chat's close publishes no status: its scheduler says so.
    unwatchPauses = host?.usageLimitContinue.onDispositionChange((id) => recovery.statusChanged(id))
    // Every end of a usage-limit pause publishes the chat's status (its continue's state).
    unwatchStatus = host?.subscribeStatus({
      id: 'connector-reply-pauses',
      emit: (e) => {
        const list = e.type === 'status' ? [e.session] : e.type === 'snapshot' ? e.sessions : []
        list.forEach((s) => recovery.statusChanged(s.sessionId))
      }
    })
    if (host) {
      void recovery.boot()
      void localTurnReplies.flush()
    }
  }
  const stop = onStructuredAgentSessionHostChanged(boot)
  signal.addEventListener('abort', () => {
    ;[stop, unwatchStatus, unwatchPauses].forEach((fn) => fn?.())
    setConnectorClaimSource(null)
    recovery.dispose()
    localTurnReplies.dispose()
  })
  boot()
  return {
    slackNotice: recovery.slackNotice,
    flushSlackHolds: recovery.flushSlackHolds,
    fill: async (turn: Parameters<typeof fill>[0]) => {
      const filledTurn = await fill(turn)
      recovery.turnEnded(turn.sessionId)
      return filledTurn
    },
    admitted: (sessionId: string) => recovery.admitted(sessionId),
    enqueueLocalTurnReply: (event: Parameters<EnqueueLocalTurnReply>[0], mode?: string) =>
      mode === 'watched' ? localTurnReplies.persistWatched(event) : localTurnReplies.enqueue(event),
    flushLocalTurnReplies: () => void localTurnReplies.flush()
  }
}
