// Orchestrates pushing a native Bot chat into a paired local IM DM topic without importing platform modules.
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentPaneWorkspace } from '../agent-hooks/observations/agent-transition-detector'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import {
  findLinkForPane,
  findLinksForSession,
  writeLink,
  type ExternalConversationLinkStore
} from '../external-conversations/external-conversation-links'
import { adoptSessionWorkersForConnector } from '../runtime/orchestration/db/connector-workers/adopt-session-workers-for-connector'
import { enqueueCapturedTurnRetry, flushCapturedTurnRetries } from './continue-in-connector-capture'
import { buildNativeChatSummary } from './continue-in-connector-summary'
import {
  ContinueInConnectorError,
  getContinueInConnectorAdapter,
  listContinueInConnectorAdapters,
  type CapturedTurnCompletion,
  type ContinueInConnectorAdapter,
  type ContinueInConnectorChannel,
  type ContinueInConnectorInput,
  type ContinueInConnectorResult,
  type ContinueInConnectorRuntime
} from './continue-in-connector-contract'

export * from './continue-in-connector-contract'
export * from './continue-in-connector-summary'

const inFlightSessions = new Set<string>()
const pendingWorkerAdoptions = new Map<string, readonly string[]>()

function tryAdoptWorkers(
  runtime: ContinueInConnectorRuntime,
  externalId: string,
  lineageIds: readonly string[]
): void {
  try {
    adoptSessionWorkersForConnector(runtime.getOrchestrationDb?.(), lineageIds)
    pendingWorkerAdoptions.delete(externalId)
  } catch (error) {
    pendingWorkerAdoptions.set(externalId, [...lineageIds])
    console.warn('[continue-in-connector] worker adoption failed; queued for retry', error)
  }
}

function retryPendingWorkerAdoption(runtime: ContinueInConnectorRuntime, externalId: string): void {
  const pending = pendingWorkerAdoptions.get(externalId)
  if (pending) {
    tryAdoptWorkers(runtime, externalId, pending)
  }
}

function findExistingLink(
  store: ExternalConversationLinkStore,
  sessionIds: readonly string[]
): ExternalConversationLink | null {
  for (const id of sessionIds) {
    const bySession = findLinksForSession(store, id)[0]?.link
    if (bySession) {
      return bySession
    }
    const byPane = findLinkForPane(store, chatPaneKey(id))?.link
    if (byPane) {
      return byPane
    }
  }
  return null
}

function alreadyLinkedResult(
  bot: Bot,
  existing: ExternalConversationLink
): ContinueInConnectorResult {
  return {
    status: 'already_linked',
    channel: existing.source,
    botId: bot.id,
    botName: bot.name,
    sessionId: existing.sessionId,
    externalId: existing.externalId,
    ...(existing.place ? { place: existing.place } : {}),
    alreadyLinked: true
  }
}

async function resolveTargetAdapter(
  bot: Bot,
  runtime: ContinueInConnectorRuntime,
  requested?: ContinueInConnectorChannel,
  appId?: string
): Promise<ContinueInConnectorAdapter> {
  if (requested) {
    const adapter = getContinueInConnectorAdapter(requested)
    if (!adapter) {
      throw new ContinueInConnectorError(
        'channel_unavailable',
        `Channel "${requested}" is not installed on this host.`
      )
    }
    const status = await adapter.checkAvailable(bot, runtime, appId)
    if (!status.available) {
      throw new ContinueInConnectorError(
        'channel_unavailable',
        status.reason ?? `${adapter.label} is not paired or connected for ${bot.name}.`,
        { channel: requested, ...(appId ? { appId } : {}) }
      )
    }
    return adapter
  }

  const candidates: { adapter: ContinueInConnectorAdapter; lastActivityAt: number }[] = []
  const reasons: string[] = []
  for (const adapter of listContinueInConnectorAdapters()) {
    const status = await adapter.checkAvailable(bot, runtime, appId)
    if (status.available) {
      candidates.push({ adapter, lastActivityAt: status.lastActivityAt })
    } else if (status.reason) {
      reasons.push(`${adapter.label}: ${status.reason}`)
    }
  }
  if (candidates.length === 0) {
    throw new ContinueInConnectorError(
      'no_connector_available',
      reasons.length > 0
        ? `No paired and connected IM channel is available for ${bot.name} (${reasons.join('; ')}).`
        : `No paired and connected Feishu / Lark DM is available for ${bot.name}.`
    )
  }
  if (candidates.length === 1) {
    return candidates[0]!.adapter
  }
  const sorted = [...candidates].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  if (sorted[0]!.lastActivityAt > 0 && sorted[0]!.lastActivityAt > sorted[1]!.lastActivityAt) {
    return sorted[0]!.adapter
  }
  const channels = sorted.map((entry) => entry.adapter.channel)
  throw new ContinueInConnectorError(
    'ambiguous_channel',
    `Multiple IM channels are connected for ${bot.name} (${channels.join(', ')}). Specify --channel ${channels.join('|')}.`,
    { availableChannels: channels }
  )
}

export async function continueNativeChatInConnector(
  runtime: ContinueInConnectorRuntime,
  input: ContinueInConnectorInput
): Promise<ContinueInConnectorResult> {
  const { bot, sessionId, agent, channel, appId, signal } = input
  if (bot.paused) {
    throw new ContinueInConnectorError(
      'bot_paused',
      `${bot.name} is paused. Resume the bot before continuing this chat in IM.`
    )
  }
  const seam = runtime.getSeam()
  if (!seam || seam.signal.aborted) {
    throw new ContinueInConnectorError(
      'connectors_disabled',
      'Local connector seam is unavailable on this host.'
    )
  }

  const lineageIds = [...new Set([sessionId, ...(input.lineageSessionIds ?? [])])]
  const existing = findExistingLink(runtime.store, lineageIds)
  if (existing) {
    await flushCapturedTurnRetries(existing.externalId, seam.signal)
    const current = findExistingLink(runtime.store, lineageIds)
    if (current) {
      retryPendingWorkerAdoption(runtime, current.externalId)
      return alreadyLinkedResult(bot, current)
    }
  }

  if (inFlightSessions.has(sessionId)) {
    throw new ContinueInConnectorError(
      'continue_in_progress',
      'This chat is already being continued in IM. Wait for the first request to finish.'
    )
  }
  inFlightSessions.add(sessionId)
  const capturedCompletions: CapturedTurnCompletion[] = []
  let stopWatchingCompletions: (() => void) | undefined
  let releaseCommitGate!: () => void
  const untilCommitted = new Promise<void>((resolve) => {
    releaseCommitGate = resolve
  })
  try {
    // Watch turn completions before any async work so an in-flight turn finishing mid-handoff is never missed.
    stopWatchingCompletions = runtime.watchTurnCompletion?.(lineageIds, (completion) => {
      capturedCompletions.push(completion)
    })

    const adapter = await resolveTargetAdapter(bot, runtime, channel, appId)
    const summary = await buildNativeChatSummary({
      botName: bot.name,
      record: input.record,
      readJournal: runtime.readJournal ? () => runtime.readJournal!(sessionId) : undefined
    })

    const anchor = await adapter.openAnchorThread({
      bot,
      sessionId,
      summary,
      runtime,
      ...(appId ? { appId } : {}),
      signal,
      untilCommitted
    })

    const raced = findExistingLink(runtime.store, lineageIds)
    if (raced) {
      await flushCapturedTurnRetries(raced.externalId, seam.signal)
      const current = findExistingLink(runtime.store, lineageIds)
      if (current) {
        retryPendingWorkerAdoption(runtime, current.externalId)
        return alreadyLinkedResult(bot, current)
      }
    }

    const now = runtime.now?.() ?? Date.now()
    const workspace: AgentPaneWorkspace = {
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      sshHostId: null
    }
    const link: ExternalConversationLink = {
      source: anchor.source,
      externalId: anchor.externalId,
      sessionId,
      agent,
      agentSwitchFence: 0,
      paneKey: chatPaneKey(sessionId),
      bot: { kind: 'bot', botId: bot.id },
      ...((anchor.title ?? summary.title) ? { title: anchor.title ?? summary.title } : {}),
      ...(anchor.place ? { place: anchor.place } : {}),
      opener: {
        role: 'owner',
        ...(anchor.openerName ? { name: anchor.openerName } : {}),
        dm: true
      },
      mirror: true,
      mirrorChosen: true,
      seenAt: now,
      createdAt: now
    }

    writeLink(runtime.store, workspace, link)
    tryAdoptWorkers(runtime, link.externalId, lineageIds)
    // Detach temporary watcher before seam attaches live events so no completion is delivered twice.
    stopWatchingCompletions?.()
    stopWatchingCompletions = undefined
    seam.attachExistingLink(workspace, link, { adoptInFlightTurn: true })
    releaseCommitGate()
    if (capturedCompletions.length > 0 && runtime.enqueueCapturedTurnReply) {
      const enqueue = runtime.enqueueCapturedTurnReply
      const isStillLinked = (): boolean => {
        const current = findExistingLink(runtime.store, lineageIds)
        return current?.source === link.source && current.externalId === link.externalId
      }
      const seenTurns = new Set<string>()
      for (const completion of capturedCompletions) {
        if (!seenTurns.has(completion.turnId)) {
          seenTurns.add(completion.turnId)
          let settled = false
          try {
            settled = (await enqueue(link, completion, isStillLinked)) !== false
          } catch (error) {
            console.warn(
              '[continue-in-connector] could not persist captured turn reply; queued for retry',
              error
            )
          }
          if (!settled) {
            enqueueCapturedTurnRetry({
              link,
              completion,
              isStillLinked,
              persist: () => enqueue(link, completion, isStillLinked),
              onSaved: () => adapter.afterLinked?.({ bot, anchor, link, runtime }),
              signal: seam.signal
            })
          }
        }
      }
    }
    await adapter.afterLinked?.({ bot, anchor, link, runtime })
    runtime.notifyConversationLinked?.()

    return {
      status: 'continued',
      channel: anchor.source,
      ...(anchor.appId ? { appId: anchor.appId } : {}),
      botId: bot.id,
      botName: bot.name,
      sessionId,
      externalId: anchor.externalId,
      chatId: anchor.chatId,
      rootMessageId: anchor.rootMessageId,
      ...(anchor.threadId ? { threadId: anchor.threadId } : {}),
      title: anchor.title ?? summary.title,
      alreadyLinked: false
    }
  } finally {
    releaseCommitGate()
    stopWatchingCompletions?.()
    inFlightSessions.delete(sessionId)
  }
}
