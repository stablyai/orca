// What a bot's tools are and what is wrong with them, read on the host that runs it: the tools
// themselves cheaply, and a check that starts the servers only for readers that show it.
import { translate } from '@/i18n/i18n'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { readHostBots, useBots } from '@/lib/bot-catalog'
import { botRefKey, callBotRpc, isSameBot, type BotRef } from '@/lib/bot-hosts'
import { isBotAppTool } from '../../../../shared/bots/bot-connector-entries'
import type { BotOwnTool, BotToolProblem, BotTools } from '../../../../shared/bot-tools'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  botChangeConcerns,
  type BotChangeKind,
  type BotChangeScope
} from '../../../../shared/bots/bot-change-scope'
import { notifyToolReaders, subscribe, toolsRevision } from './bot-tools-revision'
import {
  basisDrops,
  droppedOf,
  problemsUnder,
  rememberBasis,
  StaleCheck
} from './bot-tool-check-basis'

type Problems = Record<string, BotToolProblem>

/** all: every server, as Tools shows them; remote: the URL servers only, so no command starts. */
type CheckScope = 'all' | 'remote'
const CHECK_SCOPES: readonly CheckScope[] = ['all', 'remote']

/** One check of the bot's servers, kept while some reader shows it; the last to go stops it. */
type Check = { problems: Promise<Problems>; settled: Problems | null; users: number; done: boolean }

type BotToolReads = {
  bot: BotRef
  revision: number
  /** The agent the host checked with: sign-ins live in each agent's own CLI. */
  agent: string | null
  tools: Promise<BotTools>
  checks: Partial<Record<CheckScope, Check>>
  /** The host changed while no view showed it: the next view reads the tools again. */
  stale?: boolean
  /** The host's `checkBasis` the checks ran with; undefined until the tools are read. */
  basis?: string | null
}
// Shared by every row and card of a bot until the next change: a check starts its servers. Keyed by botRefKey.
const reads = new Map<string, BotToolReads>()
const MAX_CLOSED_READS = 64

// Readers of a bot's tools, told when another window or the host changed them (a sign-in's state).
const listReaders = new Map<string, Set<(tools: BotTools) => void>>()
let listeningForHost = false
const TOOL_KINDS: readonly BotChangeKind[] = ['settings', 'bot']

function pruneClosedReads(): void {
  const limit = listReaders.size + MAX_CLOSED_READS
  if (reads.size <= limit) {
    return
  }
  for (const [key, read] of reads) {
    if (reads.size <= limit) {
      break
    }
    if (!listReaders.has(key) && Object.values(read.checks).every((entry) => entry.users === 0)) {
      reads.delete(key)
    }
  }
}

/**
 * The host says its bots changed (in any window, or on its own: a sign-in ended, couldn't start):
 * every shown bot's tools are read again, and the checks under way keep running. A bot no view
 * shows waits for its next view instead, and is forgotten unless it holds a finished check and
 * the host still lists it.
 */
function rereadToolLists(hostId: ExecutionHostId, scope: BotChangeScope | undefined): void {
  let listed: Set<string> | undefined
  for (const [key, read] of reads) {
    if (
      read.bot.hostId !== hostId ||
      !botChangeConcerns(scope, { botId: read.bot.id, kinds: TOOL_KINDS })
    ) {
      continue
    }
    if (!listReaders.has(key)) {
      listed ??= new Set(readHostBots(hostId).map((bot) => bot.id))
      if (finishedCheck(read) && listed.has(read.bot.id)) {
        read.stale = true
      } else {
        reads.delete(key)
      }
      continue
    }
    const tools = callBotRpc<BotTools>(read.bot, 'bots.tools.list', { botId: read.bot.id })
    read.tools = tools
    void tools.then(
      (next) => {
        if (droppedForBasis(key, read, next)) {
          return
        }
        for (const reader of listReaders.get(key) ?? []) {
          reader(next)
        }
      },
      () => {}
    )
  }
}

// A Codex Arguments change drops only that bot's reads; its readers alone check again.
const { invalidate, droppedForBasis } = basisDrops(reads, (read) => stopUnfinishedChecks(read))

function listenForHostChanges(): void {
  if (!listeningForHost && typeof window !== 'undefined') {
    listeningForHost = true
    onBotsChanged(rereadToolLists, undefined, { kinds: TOOL_KINDS })
  }
}

function onToolList(bot: BotRef, reader: (tools: BotTools) => void): () => void {
  const key = botRefKey(bot)
  const readers = listReaders.get(key) ?? new Set()
  listReaders.set(key, readers)
  readers.add(reader)
  return () => {
    readers.delete(reader)
    if (readers.size === 0) {
      listReaders.delete(key)
      pruneClosedReads()
    }
  }
}

// Bumped when a check starts or ends, so readers that only show a finished check read it.
let checked = 0
function checksChanged(): void {
  checked += 1
  notifyToolReaders()
}

function readsFor(bot: BotRef, agent: string | null): BotToolReads {
  const key = botRefKey(bot)
  const cached = reads.get(key)
  if (cached?.revision === toolsRevision() && cached.agent === agent) {
    if (cached.stale) {
      cached.stale = false
      cached.tools = callBotRpc<BotTools>(cached.bot, 'bots.tools.list', { botId: bot.id })
      void cached.tools.then(
        (next) => droppedForBasis(key, cached, next),
        () => {}
      )
    }
    reads.delete(key)
    reads.set(key, cached)
    return cached
  }
  if (cached) {
    stopUnfinishedChecks(cached)
  }
  listenForHostChanges()
  const ref = { hostId: bot.hostId, id: bot.id }
  const fresh: BotToolReads = {
    bot: ref,
    revision: toolsRevision(),
    agent,
    tools: callBotRpc<BotTools>(ref, 'bots.tools.list', { botId: bot.id }),
    checks: {}
  }
  rememberBasis(fresh)
  reads.delete(key)
  reads.set(key, fresh)
  pruneClosedReads()
  return fresh
}

/** Asks the host to stop the bot's checks still under way, and forgets them. */
function stopUnfinishedChecks(read: BotToolReads): void {
  const unfinished = CHECK_SCOPES.filter((scope) => read.checks[scope]?.done === false)
  if (unfinished.length === 0) {
    return
  }
  for (const scope of unfinished) {
    delete read.checks[scope]
  }
  void callBotRpc(read.bot, 'bots.tools.cancelProblems', { botId: read.bot.id }).catch(() => {})
  checksChanged()
}

/** Joins the scope's check, starting it if none runs; the release stops it once nobody shows it. */
function holdCheck(read: BotToolReads, scope: CheckScope): [Check, () => void] {
  let check = read.checks[scope]
  if (!check) {
    const started: Check = {
      problems: callBotRpc<{ problems: Problems; checkBasis?: string }>(
        read.bot,
        'bots.tools.problems',
        { botId: read.bot.id, scope }
      )
        // Ran under settings the tools' read didn't (a change in between): read both again.
        .then((answer) => problemsUnder(answer, read, () => invalidate(botRefKey(read.bot), read))),
      settled: null,
      users: 0,
      done: false
    }
    void started.problems
      .then(
        (problems) => {
          started.settled = problems
        },
        () => {}
      )
      .finally(() => {
        started.done = true
        checksChanged()
      })
    read.checks[scope] = started
    check = started
    checksChanged()
  }
  const held = check
  held.users += 1
  return [
    held,
    () => {
      held.users -= 1
      const all = Object.values(read.checks)
      if (all.every((entry) => entry.users === 0)) {
        stopUnfinishedChecks(read)
      }
    }
  ]
}

/** A finished check of the bot's servers, without starting one: the widest that has finished. */
function finishedCheck(read: BotToolReads): Problems | null {
  return read.checks.all?.settled ?? read.checks.remote?.settled ?? null
}

export type BotToolsView =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; tools: BotTools; problems: Record<string, BotToolProblem> }

const LOADING: BotToolsView = { status: 'loading' }

/**
 * What a reader learns of the tools' state. check: every server, as Tools shows them. apps: the URL
 * servers, only when the bot has one (the Connectors list). finished: a check someone else ran,
 * never starting one (badges, counts). none: the tools alone (Add to <bot>).
 */
export type BotToolsCheck = 'check' | 'apps' | 'finished' | 'none'

// A tool Orca signs in to or whose key is missing isn't checked: its state is already known, so it is never unconfirmed.
const unconfirmed = (tools: readonly BotOwnTool[], detail?: string): Problems =>
  Object.fromEntries(
    tools
      .filter((tool) => !tool.signIn && !tool.keyMissing)
      .map((tool) => [tool.name, { kind: 'unconfirmed' as const, ...(detail ? { detail } : {}) }])
  )

/**
 * The bot's tools, then what is wrong with them (a check starts the servers, so it comes later),
 * read again when the bot changes agent; null reads nothing.
 */
export function useBotTools(
  bot: BotRef | null,
  check: BotToolsCheck = 'check'
): { view: BotToolsView } {
  const current = useSyncExternalStore(subscribe, toolsRevision)
  const finished = useSyncExternalStore(subscribe, () => (check === 'finished' ? checked : 0))
  const readsDropped = useSyncExternalStore(subscribe, () => (bot ? droppedOf(botRefKey(bot)) : 0))
  const agent = useBots(bot !== null).find((entry) => bot && isSameBot(entry, bot))?.agent ?? null
  const [view, setView] = useState<BotToolsView>(LOADING)
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  useEffect(() => {
    if (!botId || !hostId) {
      return
    }
    let live = true
    let release: (() => void) | null = null
    const ref = { hostId, id: botId }
    const read = readsFor(ref, agent)
    // Read again for a change elsewhere: the tools (and their sign-ins) update, the check stays.
    const stopListening = onToolList(
      ref,
      (tools) =>
        live && setView((shown) => (shown.status === 'ready' ? { ...shown, tools } : shown))
    )
    void read.tools.then(
      (tools) => {
        if (!live) {
          return
        }
        const own = 'own' in tools ? tools.own : []
        const scope: CheckScope | null =
          check === 'check' && own.length > 0
            ? 'all'
            : // An app Orca signs in to is checked too: its name can be taken in the agent's config.
              check === 'apps' && own.some(isBotAppTool)
              ? 'remote'
              : null
        if (!scope) {
          setView({
            status: 'ready',
            tools,
            problems: check === 'finished' ? (finishedCheck(read) ?? {}) : {}
          })
          return
        }
        setView({ status: 'ready', tools, problems: unconfirmed(own) })
        const [held, letGo] = holdCheck(read, scope)
        release = letGo
        // A check settles only the problems: the tools may have been read again since it started.
        const showProblems = (problems: Problems): void => {
          if (live) {
            setView((shown) => ({
              status: 'ready',
              tools: shown.status === 'ready' ? shown.tools : tools,
              problems
            }))
          }
        }
        void held.problems.then(showProblems, (error: unknown) =>
          // A stale answer is read again in its place.
          error instanceof StaleCheck
            ? undefined
            : showProblems(
                unconfirmed(
                  own,
                  translate(
                    'bots.tools.checkUnfinished',
                    'The native check did not finish. Check again to retry.'
                  )
                )
              )
        )
      },
      (error: unknown) =>
        live &&
        setView({
          status: 'error',
          message: error instanceof Error ? error.message : String(error)
        })
    )
    return () => {
      live = false
      stopListening()
      release?.()
    }
  }, [botId, hostId, agent, check, current, finished, readsDropped])
  return { view: botId ? view : LOADING }
}
