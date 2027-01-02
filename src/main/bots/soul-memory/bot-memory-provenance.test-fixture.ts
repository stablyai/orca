// A bot whose MEMORY.md, SOUL.md and chats run in memory, for the memory provenance tests.
import { HELD_BOT_RULES, TAKEN } from '../turns/bot-turn-rules.test-fixture'
import { basename, dirname, join } from 'node:path'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import type { BotMemoryChange } from '#shared/bot-memory-lines'
import type { BotMemoryAfter } from '#shared/bots/turns/bot-memory-source'
import { botMemorySourcesOf, gatherBotMemorySources } from '#shared/bots/turns/bot-memory-source'
import { botHomeEditorSave } from './bot-memory-editor-save'
import { createBotMemoryHistory } from './bot-memory-history'
import { createBotMemoryRecord } from './bot-memory-record'
import { type BotSoulAuthor, BotSoulRecord } from './bot-soul-record'
import { createBotTurnContext } from '../turns/bot-turn-context'
import type { BotChatJournal } from '../turns/bot-turn-rows'

const EPOCH = 'epoch'
const NO_READS = {
  turnsRanSince: 0,
  peersChecked: 0,
  sourcesAfter: 0,
  sourcesAfterMany: 0,
  latestTurn: 0
}
export const FOLDER = '/home/me/.orca/bots/scout'
export const MEMORY = join(FOLDER, 'MEMORY.md')
export const SOUL = join(FOLDER, 'SOUL.md')

export const said = (
  text: string,
  extra: Pick<AgentJournalMessageItem, 'origin' | 'asker' | 'memorySource'> = {}
): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }],
  ...extra
})
export const asker = (name: string) => ({
  origin: 'connector' as const,
  asker: {
    source: 'slack' as const,
    userId: `U-${name}`,
    name,
    role: 'member' as const,
    place: { kind: 'public_channel' as const, id: 'C1' },
    url: 'https://app.slack.com/client/T1/C1'
  }
})
/** The bot writing `line` into MEMORY.md, as its edit shows it. */
export const edits = (line: string, path = MEMORY): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'Edit',
  input: { file_path: path, new_string: line },
  state: 'completed'
})

export function bot(memory: string, turnEndWaitMs?: number, options?: { chats?: BotChatJournal }) {
  const files = new Map([
    [MEMORY, memory],
    [SOUL, 'Be brief.']
  ])
  let beforeReplace = (): void => {}
  let failing = 0
  /** A line another writer adds, and records, while the next MEMORY.md read is under way. */
  let racing: string | null = null
  const fs = {
    readText: async (path: string) => {
      const text = files.get(path) ?? null
      if (path === MEMORY && racing !== null) {
        files.set(MEMORY, `${text ?? ''}${racing}\n`)
        racing = null
        await record.after('bot-1', async () => files.get(MEMORY) ?? null)
      }
      return text
    },
    listNames: async (folder: string) =>
      [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path)),
    replaceText: async (path: string, expected: string, text: string) => {
      beforeReplace()
      if (failing > 0) {
        failing -= 1
        return false
      }
      if (files.get(path) !== expected) {
        return false
      }
      files.set(path, text)
      return true
    },
    writeText: async (path: string, text: string, options?: { exclusive?: boolean }) => {
      if (options?.exclusive && files.has(path)) {
        return false
      }
      files.set(path, text)
      return true
    },
    fileMissing: async (path: string) => path !== FOLDER && !files.has(path)
  }
  const journals = new Map<string, AgentJournalRenderItem[]>()
  const counts = { ...NO_READS }
  let failOwnSources = 0
  let stored: string | null = null
  const history = createBotMemoryHistory({
    read: async () => stored,
    write: async (_, text) => void (stored = text),
    bots: async () => ['bot-1']
  })
  const record = createBotMemoryRecord(fs, history)
  const soul = new BotSoulRecord(fs, () => ({ team: 'k1', by: {} }))
  const soulChanges: [before: string, after: string, by?: BotSoulAuthor['kind']][] = []
  soul.onChanged = ({ before, after, by }) => void soulChanges.push([before, after, by?.kind])
  const sourcesOfSession = (sessionId: string, after: BotMemoryAfter) => {
    const from = typeof after === 'object' ? (after?.epoch === EPOCH ? after.sequence : 0) : after
    return botMemorySourcesOf(
      (journals.get(sessionId) ?? [])
        .filter(({ sequence }) => sequence > from)
        .map(({ body }) => body)
    )
  }
  const defaultChats: BotChatJournal = {
    sourcesAfter: async (sessionId, after) => {
      counts.sourcesAfter += 1
      if (failOwnSources > 0) {
        failOwnSources -= 1
        throw new Error('own sources read failed')
      }
      return sourcesOfSession(sessionId, after)
    },
    sourcesAfterMany: async (sessions) => {
      counts.sourcesAfterMany += 1
      const gathered = gatherBotMemorySources()
      for (const { sessionId, after } of sessions) {
        gathered.sources(sourcesOfSession(sessionId, after))
      }
      return gathered.read()
    },
    latestTurn: async (sessionId) => {
      counts.latestTurn += 1
      return journals.get(sessionId) ?? []
    },
    turnsRanSince: async (sessionIds, opened, limit) => {
      counts.turnsRanSince += 1
      counts.peersChecked += sessionIds.length
      const matched: string[] = []
      for (const sessionId of sessionIds) {
        if (matched.length >= limit) {
          break
        }
        const ran = (journals.get(sessionId) ?? []).some(
          ({ body }) =>
            body.kind === 'turn' &&
            (body.state === 'running' || opened === null || (body.completedAt ?? opened) >= opened)
        )
        if (ran) {
          matched.push(sessionId)
        }
      }
      return matched
    }
  }
  const context = createBotTurnContext(
    fs,
    undefined,
    options?.chats ?? defaultChats,
    undefined,
    { memory: record, soul },
    undefined,
    undefined,
    undefined,
    undefined,
    turnEndWaitMs
  )
  const notes: string[] = []
  /** Each session-record write of a turn end: where it read through. */
  const saved: [string, string | undefined][] = []
  /** `delivered: false`: the agent resumed, so what it holds is unknown. `earlier`: rows from before
   *  its launch; `recordedKeys`: what its session record kept from then. */
  const conversation = (
    sessionId: string,
    delivered = true,
    earlier: AgentJournalItemBody[] = [],
    recordedKeys?: AgentSessionBotContextKeys
  ) => {
    const journal: AgentJournalRenderItem[] = delivered ? [] : (journals.get(sessionId) ?? [])
    journals.set(sessionId, journal)
    const show = (bodies: AgentJournalItemBody[]): void => {
      for (const body of bodies) {
        journal.push({
          itemId: `${sessionId}-${journal.length}`,
          revision: 1,
          sequence: journal.length + 1,
          observedAt: 1,
          body
        })
      }
    }
    show(earlier)
    context.launched(
      sessionId,
      'bot-1',
      FOLDER,
      { soul: 'Be brief.', memory },
      delivered,
      HELD_BOT_RULES,
      !delivered,
      recordedKeys
    )
    return {
      /** A turn start: what its agent is sent, now given. */
      started: async () => {
        context.handedOver?.(sessionId, said('go'))
        const plan = await context.plan(sessionId, said('go'))
        plan?.given(TAKEN)
        return plan?.text ?? null
      },
      /** A turn start the ride-along doesn't go with, such as a message with an attachment or mail:
       *  what its agent is sent, now given unless the agent never took it. */
      startedUncarried: async (taken = true) => {
        const message = said('see attached')
        context.handedOver?.(sessionId, message)
        const plan = await context.launchUpdate?.(sessionId, message)
        if (taken) {
          plan?.given(TAKEN)
        }
        return plan?.text ?? null
      },
      /** A turn start returning the full plan (text + note), without swallowing it. */
      startPlan: async (kind: 'plan' | 'launchUpdate') => {
        const message = kind === 'plan' ? said('go') : said('see attached')
        context.handedOver?.(sessionId, message)
        const plan =
          kind === 'plan'
            ? await context.plan(sessionId, message)
            : await context.launchUpdate?.(sessionId, message)
        plan?.given(TAKEN)
        return plan ?? null
      },
      /** Rows of a turn still running. */
      running: show,
      /** A turn observed running without a handover (e.g. Claude/ACP wake-up turn). */
      woke: () => context.turnRunning?.(sessionId),
      /** A subagent row inside a running turn (non-root producer). */
      runningSubagent: (agentId: string, ...bodies: AgentJournalItemBody[]) => {
        const at = journal.length
        show(bodies)
        for (let i = at; i < journal.length; i += 1) {
          journal[i] = { ...journal[i]!, agentId }
        }
      },
      /** Starts `turnEnded` whose `readItems` waits on `gate` before returning. */
      beginEnded: (gate: Promise<void>, ...bodies: AgentJournalItemBody[]) => {
        show(bodies)
        context.turnEnded?.(
          sessionId,
          `t${journal.length}`,
          async () => {
            await gate
            return { items: journal, openerIds: new Map() }
          },
          async (_id, body) => void notes.push(`${sessionId}: ${body.text}`)
        )
      },
      /** Rows the conversation shows, then the end of what ran (one turn or a queued batch). */
      ended: async (...bodies: AgentJournalItemBody[]) => {
        show(bodies)
        const turn = bodies.findLast((body) => body.kind === 'turn')
        const turnId = turn?.kind === 'turn' ? turn.turnId : `t${journal.length}`
        context.turnEnded?.(
          sessionId,
          turnId,
          // As the host reads it: a first end's window opens at the turn's own prompt.
          async (since) => {
            const opener = turn?.kind === 'turn' ? turn.userItemId : undefined
            const from = since ?? journal.find(({ itemId }) => itemId === opener)?.sequence ?? 0
            return {
              items: journal.filter(({ sequence }) => sequence >= from),
              openerIds: new Map(),
              cursor: { epoch: EPOCH, sequence: journal.length }
            }
          },
          async (_id, body) => void notes.push(`${sessionId}: ${body.text}`),
          undefined,
          (keys) => void saved.push([sessionId, keys.readThrough])
        )
        await record.after('bot-1', async () => undefined)
      }
    }
  }
  return {
    conversation,
    counts,
    resetCounts: () => void Object.assign(counts, NO_READS),
    failOwnSourcesReads: (count: number) => (failOwnSources = count),
    history: () => record.history('bot-1'),
    notes,
    saved,
    read: () => files.get(MEMORY) ?? '',
    write: (text: string) => files.set(MEMORY, text),
    writeSoul: (text: string) => files.set(SOUL, text),
    soulChanges,
    raceNextRead: (line: string) => (racing = line),
    remove: () => files.delete(MEMORY),
    /** Forget, as Settings runs it, or as a chat's own `orca bot memory forget` does. */
    forget: (fact: string, sessionId?: string) =>
      record.forget(
        'bot-1',
        FOLDER,
        fact,
        sessionId ? { kind: 'bot', sessionId } : { kind: 'owner' }
      ),
    /** A tidy-up or Settings edit: `change` from the record's queue. */
    change: (author: 'tidy-up' | 'owner', change: BotMemoryChange) =>
      record.change('bot-1', FOLDER, { kind: author }, () => change),
    /** The owner's save of `path` from an editor tab, as the host's file save runs it. */
    editorSave: (path: string) =>
      botHomeEditorSave(path, {
        bots: () => [{ id: 'bot-1', folder: 'scout' }],
        botsRoot: () => dirname(FOLDER),
        fs,
        record,
        soul
      }),
    onReplace: (run: () => void) => (beforeReplace = run),
    failReplaces: (count: number) => (failing = count)
  }
}
