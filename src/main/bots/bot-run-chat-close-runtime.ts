// The finished run chat closer on this host: its chat records, settings and the bot chat close.
import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { isFinalAutomationRunStatus } from '../../shared/automations/history/automation-run'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { onAgentSessionViewerLeft } from '../native-chat/agent-session-wire/publication/subscribers/agent-session-viewer-left'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { resolveHostOwnedSetting } from '../../shared/settings/host-owned-settings'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { findLinksForSession } from '../external-conversations/external-conversation-links'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botConversationCleanupRun } from '../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { Store } from '../persistence/loading-store/store'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionAwaitsMail } from '../runtime/orchestration/db/bot-requests/bot-request-sender-pending'
import { structuredSessionMailReach } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { botTurns } from './bot-automation-sessions'
import { closeBotSession } from './bot-chat-session'
import { BotRunChatCloser } from './bot-run-chat-close'
import { runChatQueueAtRest } from './bot-run-chat-queued-hold'
import { botOfSession } from './bot-session-tabs'
import { retireCapturedStructuredSessionSurface } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { structuredSessionCloseSettled } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'

/** The session a chat runs in now; a /clear moves it on while the chat keeps its first id. */
function liveSession(sessionId: string): string {
  const records = readAgentSessionRecordStore()
  return (records && lineageLiveSession(records, sessionId)?.sessionId) ?? sessionId
}

/** What held a finished run chat open may have ended (its turn, its last viewer): it counts down
 *  again. One lookup by the chat's /clear root. */
export function wakeRunChat(
  runtime: Pick<OrcaRuntimeService, 'botRunChatCloser'>,
  sessionId: string
): void {
  runtime.botRunChatCloser?.wake([sessionId])
}

/** A chat's /clear root; the resolver is cached per lineage change, so this is one map walk. */
function rootOf(sessionId: string): string {
  const records = readAgentSessionRecordStore()
  return records && isOrcaSessionId(sessionId)
    ? createCanonicalOrcaSessionResolver(records)(sessionId)
    : sessionId
}

/** Starts the closer on this host's runtime and keeps its timer in step with Close after. */
export function startBotRunChatCloser(runtime: OrcaRuntimeService, store: Store): BotRunChatCloser {
  const closer: BotRunChatCloser = new BotRunChatCloser({
    path: () => join(getProfileUserDataPath(), 'bot-run-chat-close.jsonl'),
    read: async (path) => {
      try {
        return await readFile(path, 'utf8')
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null
        }
        throw error
      }
    },
    append: (path, text) => appendFile(path, text, { mode: 0o600 }),
    write: (path, text) => writePluginFileAtomically(path, text, { mode: 0o600 }),
    now: () => Date.now(),
    bots: () => runtime.bots.list(),
    hostDefault: () => resolveHostOwnedSetting(store.getSettings(), 'botRunChatsCloseAfter'),
    ready: async () => {
      await runtime.ensureStructuredAgentSessionHost()
      if (!readAgentSessionRecordStore()) {
        throw new Error('chat records unavailable')
      }
    },
    chat: (bot, sessionId, reopened) => {
      const records = readAgentSessionRecordStore()
      const record = records?.getRecord(sessionId)
      if (!records || !record) {
        return null
      }
      // The same check the bot's chat list uses for a closed chat, for this one chat.
      const reach = structuredSessionMailReach(records, record, runtime.getOrchestrationDb())
      if (reach.kind === 'ended') {
        return null
      }
      const live = reach.kind === 'reachable' ? reach.session : record
      const home = bot.chatSessionId !== null && liveSession(bot.chatSessionId) === live.sessionId
      const linked = [sessionId, live.sessionId].some(
        (id) => findLinksForSession(store, id).length > 0
      )
      const host = getStructuredAgentSessionHost()
      return {
        lastActivityAt: live.lastTurn?.at ?? live.createdAt,
        kept:
          home ||
          linked ||
          live.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId) ||
          reach.kind === 'other-host',
        // Someone has it up: closing would take it away from them. An agent's reopen opened a tab
        // nobody asked for, so only viewing it counts.
        inUse:
          reach.kind === 'unverifiable' ||
          host?.reads.viewed(live.sessionId) === true ||
          (host?.isSessionTabVisible(live.sessionId) === true &&
            (!reopened || closer.userHasTab(sessionId)))
      }
    },
    wasRunChat: (sessionId) =>
      botConversationCleanupRun(runtime.getOrchestrationDb(), sessionId) !== null,
    automationChats: () =>
      new Set(
        (store.listAutomations?.() ?? []).flatMap((automation) => {
          const chat = automation.bot?.chat?.sessionId
          return chat ? [chat] : []
        })
      ),
    rootOf,
    busy: async (bot, sessionId, automationChats) => {
      const live = liveSession(sessionId)
      if (automationChats.has(sessionId) || automationChats.has(live) || botTurns.running(live)) {
        return 'busy'
      }
      // A continue that may still come holds the chat: one waiting for room, a reset or an account
      // switch, read from its saved journal when the chat isn't loaded.
      const host = getStructuredAgentSessionHost()
      if (!host || (await host.usageLimitContinue.chatDisposition(live)) !== 'ended') {
        return 'busy'
      }
      const items = await runtime.botItems.chatItemsAtRest(bot.id, sessionId)
      if (!items) {
        return 'item'
      }
      const unqueued = await runChatQueueAtRest(host, live)
      return unqueued
        ? () =>
            host === getStructuredAgentSessionHost() &&
            live === liveSession(sessionId) &&
            !botTurns.running(live) &&
            items() &&
            unqueued()
        : 'busy'
    },
    owesReply: (sessionId) =>
      sessionAwaitsMail(runtime.getOrchestrationDb(), [sessionId, liveSession(sessionId)]),
    close: (sessionId, admit, beforeRetire) =>
      closeRunChat(runtime, liveSession(sessionId), admit, beforeRetire)
  })
  onAgentSessionViewerLeft((sessionId) => wakeRunChat(runtime, sessionId))
  let stop: (() => void) | undefined
  const watch = () => {
    stop?.()
    const host = getStructuredAgentSessionHost()
    if (host) {
      const wake = (id: string) => closer.wake([id])
      const queue = host.reads.onQueueSettled(wake)
      const limit = host.usageLimitContinue.onChatHoldSettled(wake)
      stop = () => {
        queue()
        limit()
      }
    }
  }
  watch()
  onStructuredAgentSessionHostChanged(watch)
  store.onSettingsChanged(() => closer.settingsChanged())
  runtime.onBotsWritten(() => closer.settingsChanged())
  closer.rearm()
  void recoverRunChatCountdowns(runtime, store, closer).catch((error: unknown) =>
    console.warn('[bots] could not recover finished run chat countdowns', error)
  )
  return closer
}

async function closeRunChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  admit: () => boolean,
  beforeRetire: () => Promise<(() => boolean) | null>
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return false
  }
  const sends = () => host.deps.store.admittedSendCount(sessionId)
  const startingCount = sends()
  const current = () => host === getStructuredAgentSessionHost() && sends() === startingCount
  const outcome = await closeBotSession(runtime, sessionId, {
    admitClose: (work) => work.state === 'idle' && current() && admit(),
    retireSurface: async (authority, id, surface, tabRuntime) => {
      const check = await beforeRetire()
      return check && structuredSessionCloseSettled(id)
        ? retireCapturedStructuredSessionSurface(
            authority,
            id,
            surface,
            tabRuntime,
            false,
            () => current() && check()
          )
        : { committed: false }
    }
  })
  return outcome.stopped
}

async function recoverRunChatCountdowns(
  runtime: OrcaRuntimeService,
  store: Store,
  closer: BotRunChatCloser
): Promise<void> {
  if (runtime.bots.list().length === 0) {
    return
  }
  const finished = store
    .listAutomationRuns()
    .filter((run) => run.chatSessionId && isFinalAutomationRunStatus(run.status))
  if (finished.length === 0) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const owned = finished.flatMap((run) =>
    run.chatSessionId && botConversationCleanupRun(db, run.chatSessionId) === run.id
      ? [run.chatSessionId]
      : []
  )
  if (owned.length === 0) {
    return
  }
  await runtime.ensureStructuredAgentSessionHost()
  const records = readAgentSessionRecordStore()
  closer.recover(
    owned.flatMap((sessionId) => {
      const record = records?.getRecord(sessionId)
      const bot = record && botOfSession(runtime.bots, sessionId)
      return bot && records && structuredSessionMailReach(records, record, db).kind === 'reachable'
        ? [{ sessionId, botId: bot.id }]
        : []
    })
  )
}
