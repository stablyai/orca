import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentJournalTurnOpener } from '../../shared/agent-session/journal/agent-session-journal-turn-opener'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { withTimeout, withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'
import { untrustedContent } from '../../shared/quoted-text-fence'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { getPluginServiceForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { isUntaggedUserMessage } from './bot-turn-rows'
import type { BotTurnContext } from './bot-turn-context-types'

function privateMemoryText(message: AgentJournalMessageItem): string | null {
  if (
    !isUntaggedUserMessage(message) ||
    message.typedBy?.by !== 'host' ||
    message.asker ||
    message.automationRun ||
    message.quoted?.length ||
    message.blocks.some((block) => block.type !== 'text')
  ) {
    return null
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
  return text ? sliceAtCodeUnitLimit(redactSecretLike(text), 8000) : null
}

function privateProvider(bot: Bot | undefined, sessionId: string) {
  return bot?.chatSessionId === sessionId && !bot.shares?.length && !bot.members.length
    ? bot.memoryPlugin
    : null
}

type BotLookup = (id: string) => Bot | undefined

const RETAIN_TIMEOUT_MS = 5_000

function bindProvider(
  botId: string,
  sessionId: string,
  botById: BotLookup,
  context: BotTurnContext
) {
  const key = privateProvider(botById(botId), sessionId)
  if (!key) {
    return null
  }
  const service = getPluginServiceForRpc()
  const plugin = service?.findApprovedPlugin(key)
  if (
    !plugin ||
    !service ||
    plugin.manifest.manifestVersion !== 2 ||
    plugin.manifest.execution !== 'trusted-worker' ||
    !plugin.manifest.botMemoryProvider ||
    !plugin.manifest.main
  ) {
    return null
  }
  const current = () =>
    context.botIdForSession(sessionId) === botId &&
    privateProvider(botById(botId), sessionId) === key &&
    getPluginServiceForRpc() === service &&
    service.findApprovedPlugin(key) === plugin
  const call = async (phase: 'beforeTurn' | 'afterTurn', text: string) => {
    const budget = phase === 'beforeTurn' ? 1500 : 5000
    const worker = await withTimeout(service.eventDelivery.ensureWorker(plugin), budget, null)
    if (!worker || !current()) {
      return null
    }
    return worker.memoryTurn?.(phase, botId, text, budget)
  }
  const retain = async (text: string): Promise<boolean> => {
    const worker = await withTimeout(
      service.eventDelivery.ensureWorker(plugin),
      RETAIN_TIMEOUT_MS,
      null
    )
    if (!worker || typeof worker.memoryTurn !== 'function') {
      return false
    }
    try {
      await worker.memoryTurn('afterTurn', botId, text, RETAIN_TIMEOUT_MS)
      return true
    } catch (error) {
      console.warn('[bots] bot memory retain failed:', error)
      return false
    }
  }
  return { current, call, retain }
}

type Binding = NonNullable<ReturnType<typeof bindProvider>>

async function retainOpener(
  binding: Binding,
  itemId: string,
  turnId: string,
  readItems: (since: number | null) => Promise<TurnEndedRows>
): Promise<boolean> {
  const journal = await readItems(null)
  const turn = journal.items.findLast(
    ({ body }) => body.kind === 'turn' && body.turnId === turnId && body.state !== 'running'
  )
  if (turn?.body.kind !== 'turn' || !turn.body.userItemId) {
    return false
  }
  const opener = agentJournalTurnOpener(journal, turn.body.userItemId)
  if (opener?.itemId !== itemId || opener.body.kind !== 'message') {
    return false
  }
  const text = privateMemoryText(opener.body)
  return text ? binding.retain(text) : false
}

export function withBotPluginMemory(context: BotTurnContext, botById: BotLookup): BotTurnContext {
  // Never deliver a completed turn to a provider selected after its opening message.
  const active = new BoundedMap<string, { itemId: string; binding: Binding }>({ maxEntries: 2000 })
  const retainedTurns = new BoundedMap<string, boolean>({ maxEntries: 4000 })
  const pendingRetains = new Map<string, Set<Promise<void>>>()
  const turnsInFlight = new Set<string>()
  const trackPendingRetain = <T>(sessionId: string, run: () => Promise<T>): Promise<T> => {
    const promise = Promise.resolve().then(run)
    const tracked = promise.then(
      () => undefined,
      () => undefined
    )
    let pending = pendingRetains.get(sessionId)
    if (!pending) {
      pending = new Set()
      pendingRetains.set(sessionId, pending)
    }
    const sessionPending = pending
    sessionPending.add(tracked)
    void tracked.then(() => {
      sessionPending.delete(tracked)
      if (sessionPending.size === 0) {
        pendingRetains.delete(sessionId)
      }
    })
    return promise
  }
  const waitForPendingRetains = async (sessionId: string, timeoutMs = RETAIN_TIMEOUT_MS) => {
    const pending = pendingRetains.get(sessionId)
    if (!pending || pending.size === 0) {
      return
    }
    await withTimeout(
      Promise.all(pending).then(() => undefined),
      timeoutMs,
      undefined
    )
  }
  const scheduleRetain = (
    entry: { itemId: string; binding: Binding },
    sessionId: string,
    turnId: string,
    readItems: (since: number | null) => Promise<TurnEndedRows>
  ) => {
    const retainKey = `${sessionId}\0${turnId}`
    if (retainedTurns.get(retainKey) || turnsInFlight.has(retainKey)) {
      return
    }
    turnsInFlight.add(retainKey)
    const run = async () => {
      try {
        const result = await withTimeoutResult(
          retainOpener(entry.binding, entry.itemId, turnId, readItems),
          RETAIN_TIMEOUT_MS
        )
        if (result.ok) {
          if (result.value) {
            retainedTurns.set(retainKey, true)
          }
        } else {
          console.warn('[bots] bot memory retain failed or timed out:', turnId)
        }
      } catch (error) {
        console.warn('[bots] bot memory retain failed:', error)
      } finally {
        turnsInFlight.delete(retainKey)
      }
    }
    void trackPendingRetain(sessionId, run).catch(() => undefined)
  }
  return {
    ...context,
    dispose() {
      for (const sessionId of pendingRetains.keys()) {
        void waitForPendingRetains(sessionId)
      }
      context.dispose?.()
    },
    handedOver(sessionId, message) {
      active.delete(sessionId)
      void waitForPendingRetains(sessionId)
      context.handedOver?.(sessionId, message)
    },
    async plan(sessionId, message, held, clientMessageId) {
      const pending = context.plan(sessionId, message, held, clientMessageId)
      const botId = context.botIdForSession(sessionId)
      if (!botId || !clientMessageId) {
        return pending
      }
      const binding = bindProvider(botId, sessionId, botById, context)
      const text = binding && privateMemoryText(message)
      if (!binding || !text) {
        return pending
      }
      const [plan, note] = await Promise.all([
        pending,
        withTimeout(binding.call('beforeTurn', text), 1500, null)
      ])
      if (!binding.current()) {
        return plan
      }
      active.set(sessionId, { itemId: agentJournalSubmissionKey(clientMessageId), binding })
      if (typeof note !== 'string' || !note.trim()) {
        return plan
      }
      const recalled = untrustedContent('Recalled bot memory', sliceAtCodeUnitLimit(note, 4000))
      return {
        ...(plan ?? { given: () => {} }),
        // The sender can still be preparing history when the owner disconnects the provider.
        get text() {
          const base = plan?.text ?? ''
          return binding.current() ? [base, recalled].filter(Boolean).join('\n\n') : base
        }
      }
    },
    turnEnded(sessionId, turnId, readItems, writeNote, ended, recordKeys) {
      context.turnEnded?.(sessionId, turnId, readItems, writeNote, ended, recordKeys)
      const entry = active.get(sessionId)
      active.delete(sessionId)
      if (entry && ended?.outcome === 'success' && entry.binding.current()) {
        scheduleRetain(entry, sessionId, turnId, readItems)
      }
    }
  }
}
