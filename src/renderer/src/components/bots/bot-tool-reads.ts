import { readHostBots } from '@/lib/bot-catalog'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { BotOwnTool, BotToolProblem, BotTools } from '../../../../shared/bot-tools'
import { isBotAppTool } from '../../../../shared/bots/bot-connector-entries'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  botChangeConcerns,
  type BotChangeKind,
  type BotChangeScope
} from '../../../../shared/bots/bot-change-scope'
import { startedKey, unlisted } from './bot-tool-sign-in-state'
import { notifyToolReaders, toolsRevision } from './bot-tools-revision'

type Problems = Record<string, BotToolProblem>

/** What a check found, with the tools as listed when it started. */
export type CheckAnswer = { own: readonly BotOwnTool[]; problems: Problems }

/** all: every server, as Tools shows them; remote: the URL servers only, so no command starts. */
export type CheckScope = 'all' | 'remote'
const CHECK_SCOPES: readonly CheckScope[] = ['all', 'remote']

/** One check of the bot's servers, kept while some reader shows it; the last to go stops it. */
type Check = {
  own: readonly BotOwnTool[]
  problems: Promise<Problems>
  users: number
  done: boolean
  request: AbortController
}

export type ToolList = { pending: Promise<BotTools>; ready?: BotTools }

function fetchToolList(bot: BotRef): ToolList {
  const pending = callBotRpc<BotTools>(bot, 'bots.tools.list', { botId: bot.id })
  const list: ToolList = { pending }
  const listed = [...unlisted].filter((key) => key.startsWith(startedKey(bot, '')))
  const settle = (): void => listed.forEach((key) => unlisted.delete(key))
  void pending.then((tools) => {
    settle()
    list.ready = tools
  }, settle)
  return list
}

type BotToolReads = {
  bot: BotRef
  revision: number
  /** The agent the host checked with: sign-ins live in each agent's own CLI. */
  agent: string | null
  tools: ToolList
  checks: Partial<Record<CheckScope, Check>>
  /** The answer of the latest started check to finish, of either scope: both check every URL app. */
  finished: (CheckAnswer & { order: number }) | null
  /** The host changed while no view showed it: the next view reads the tools again. */
  stale?: boolean
}
// Shared by every row and card of a bot until the next change: a check starts its servers. Keyed by botRefKey.
const reads = new Map<string, BotToolReads>()
const MAX_CLOSED_READS = 64
let checksStarted = 0

// Readers of a bot's tools, told when another window or the host changed them (a sign-in's state).
const listReaders = new Map<string, Set<(tools: ToolList) => void>>()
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
      if (read.finished && listed.has(read.bot.id)) {
        read.stale = true
      } else {
        reads.delete(key)
      }
      continue
    }
    const tools = fetchToolList(read.bot)
    read.tools = tools
    for (const reader of listReaders.get(key) ?? []) {
      reader(tools)
    }
  }
}

function listenForHostChanges(): void {
  if (!listeningForHost && typeof window !== 'undefined') {
    listeningForHost = true
    onBotsChanged(rereadToolLists, undefined, { kinds: TOOL_KINDS })
  }
}

export function onToolList(bot: BotRef, reader: (tools: ToolList) => void): () => void {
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

// Wake readers that only show a finished check.
function checksChanged(): void {
  notifyToolReaders()
}

export function readsFor(bot: BotRef, agent: string | null): BotToolReads {
  const key = botRefKey(bot)
  const cached = reads.get(key)
  if (cached?.revision === toolsRevision() && cached.agent === agent) {
    if (cached.stale) {
      cached.stale = false
      cached.tools = fetchToolList(cached.bot)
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
    tools: fetchToolList(ref),
    checks: {},
    finished: null
  }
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
    read.checks[scope]?.request.abort()
    delete read.checks[scope]
  }
  checksChanged()
}

/** The tools whose state only the scope's check tells; a sign-in Orca holds or a missing key is known. */
export const toolsToCheck = (own: readonly BotOwnTool[], scope: CheckScope): BotOwnTool[] =>
  own.filter((tool) => !tool.signIn && !tool.keyMissing && (scope === 'all' || isBotAppTool(tool)))

/** The tools added or edited since `before` was listed. */
export function toolsChangedSince(
  before: readonly BotOwnTool[],
  own: readonly BotOwnTool[]
): BotOwnTool[] {
  const listed = new Map(before.map((tool) => [tool.name, tool]))
  return own.filter((tool) => {
    const was = listed.get(tool.name)
    return !was || was.detail !== tool.detail || was.remote !== tool.remote
  })
}

/** An answer's problems, without those of a listed tool edited or removed since. */
export function currentProblems(answer: CheckAnswer, own: readonly BotOwnTool[]): Problems {
  // A problem for a tool its list lacked stays: the check itself read a newer configuration.
  const outdated = new Set(toolsChangedSince(own, answer.own).map((tool) => tool.name))
  return Object.fromEntries(Object.entries(answer.problems).filter(([name]) => !outdated.has(name)))
}

/**
 * Joins the scope's check, starting it if none runs or the finished one missed a tool of `own`; the
 * release stops it once nobody shows it.
 */
export function holdCheck(
  read: BotToolReads,
  scope: CheckScope,
  own: readonly BotOwnTool[]
): [Check, () => void] {
  let check = read.checks[scope]
  if (!check || (check.done && toolsToCheck(toolsChangedSince(check.own, own), scope).length > 0)) {
    const request = new AbortController()
    const order = ++checksStarted
    const started: Check = {
      own,
      problems: callBotRpc<{ problems: Problems }>(
        read.bot,
        'bots.tools.problems',
        { botId: read.bot.id, scope },
        // A paired host's reply keeps the bound a one-shot call has; the subscription has none.
        { signal: request.signal, abortableLocal: true, responseTimeoutMs: 15_000 }
      ).then((answer) => answer.problems),
      users: 0,
      done: false,
      request
    }
    void started.problems
      .then(
        (problems) => {
          if (read.checks[scope] === started && order > (read.finished?.order ?? 0)) {
            read.finished = { own, problems, order }
          }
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

// A mounted reader keeps its last good list during refresh. New readers only see the current list.
export function finishedToolList(bot: BotRef, agent: string | null, revision: number) {
  const key = botRefKey(bot)
  const current = () => {
    const read = reads.get(key)
    return read?.revision === revision && read.agent === agent && !read.stale ? read : null
  }
  let shown: BotTools | Error | undefined
  return {
    snapshot: () => shown ?? current()?.tools.ready,
    answer: () => current()?.finished ?? null,
    subscribe: (notify: () => void) => {
      const read = readsFor(bot, agent)
      let live = true
      const watch = (list: ToolList) => {
        if (list.ready) {
          shown = list.ready
          return
        }
        void list.pending.then(
          (tools) => {
            if (live && read.tools === list) {
              shown = tools
              notify()
            }
          },
          (error: unknown) => {
            if (live && read.tools === list && (!shown || shown instanceof Error)) {
              shown = error instanceof Error ? error : new Error(String(error))
              notify()
            }
          }
        )
      }
      const stop = onToolList(bot, watch)
      watch(read.tools)
      return () => {
        live = false
        shown = undefined
        stop()
      }
    }
  }
}
