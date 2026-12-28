// What a bot's tools are and what is wrong with them, read on the host that runs it: the tools
// themselves cheaply, and a check that starts the servers only for readers that show it.
import { translate } from '@/i18n/i18n'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey, isSameBot, type BotRef } from '@/lib/bot-hosts'
import type { BotToolProblem, BotTools, ListedBotOwnTool } from '#shared/bot-tools'
import type { BotAgent } from '#shared/bot-types'
import type { Translate } from '@/i18n/use-translate'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { subscribe } from '@/lib/bots/settings/bot-tools-revision'
import {
  currentProblems,
  finishedToolList,
  holdCheck,
  onToolList,
  readsFor,
  retryToolsFor,
  toolRevisionFor,
  toolsChangedSince,
  toolsToCheck,
  type CheckAnswer,
  type CheckScope,
  type ToolList
} from './bot-tool-reads'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type Problems = Record<string, BotToolProblem>

const checkUnfinished = (): string =>
  translate('bots.tools.checkUnfinished', 'The check did not finish. Check again to retry.')
const notChecked = (): string =>
  translate('settings.mcpServers.status.notChecked', 'Not checked yet')

// The host leaves a tool unconfirmed with no reason when its check stopped early; the reasonless
// state is what a row shows while checking, so a finished one says why, in the reader's language.
const finishedProblems = (problems: Problems): Problems =>
  Object.fromEntries(
    Object.entries(problems).map(([name, problem]) => [
      name,
      problem.kind === 'unconfirmed' && !problem.detail
        ? { ...problem, detail: checkUnfinished() }
        : problem
    ])
  )

export type BotToolsView =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
      status: 'ready'
      tools: BotTools
      problems: Record<string, BotToolProblem>
      /** A check this reader started is under way, also for tools it lists no problem for. */
      checking?: boolean
    }

const LOADING: BotToolsView = { status: 'loading' }

/**
 * What a reader learns of the tools' state. check: every server, as Tools shows them. apps: the URL
 * servers, only when the bot has one (the Connectors list). finished: a check someone else ran,
 * never starting one (badges, counts). none: the tools alone (Add to <bot>).
 */
export type BotToolsCheck = 'check' | 'apps' | 'finished' | 'none'

const ownTools = (tools: BotTools): ListedBotOwnTool[] => ('own' in tools ? tools.own : [])

const unconfirmed = (tools: readonly ListedBotOwnTool[], detail?: string): Problems =>
  Object.fromEntries(
    tools.map((tool) => [
      tool.name,
      { kind: 'unconfirmed' as const, ...(detail ? { detail } : {}) }
    ])
  )

const finishedView = (tools: BotTools, answer: CheckAnswer | null): BotToolsView => ({
  status: 'ready',
  tools,
  problems: answer ? finishedProblems(currentProblems(answer, ownTools(tools))) : {}
})

/** While the same reader reads again, its last list stays: none would say the bot has no tools. */
function useKeptWhileLoading(view: BotToolsView, reader: string): BotToolsView {
  const [kept, setKept] = useState({ reader, view })
  if (view.status !== 'loading' && (kept.view !== view || kept.reader !== reader)) {
    setKept({ reader, view })
  }
  return view.status === 'loading' && kept.view.status === 'ready' && kept.reader === reader
    ? kept.view
    : view
}

/**
 * The bot's tools, then what is wrong with them (a check starts the servers, so it comes later),
 * read again when the bot changes agent; null reads nothing.
 */
export function useBotTools(
  bot: BotRef | null,
  check: BotToolsCheck = 'check'
): { view: BotToolsView; refreshing: boolean } {
  const agent = useBots(bot !== null).find((entry) => bot && isSameBot(entry, bot))?.agent ?? null
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const getRevision = useMemo(() => {
    const key = botId && hostId ? botRefKey({ id: botId, hostId }) : null
    return () => (key === null ? 0 : toolRevisionFor(key))
  }, [botId, hostId])
  const current = useSyncExternalStore(subscribe, getRevision)
  const request = useMemo(
    () => ({ botId, hostId, agent, check, current }),
    [botId, hostId, agent, check, current]
  )
  const passive = useMemo(
    () =>
      check === 'finished' && botId && hostId
        ? finishedToolList({ id: botId, hostId }, agent, current)
        : null,
    [check, botId, hostId, agent, current]
  )
  const list = useSyncExternalStore(
    passive?.subscribe ?? subscribeToNothing,
    passive?.snapshot ?? (() => undefined)
  )
  const finished = useSyncExternalStore(subscribe, passive?.answer ?? (() => null))
  const [result, setResult] = useState<{ request: typeof request; view: BotToolsView }>()
  useEffect(() => {
    const { botId, hostId, agent, check, current } = request
    if (!botId || !hostId || check === 'finished') {
      return
    }
    let live = true
    let release: (() => void) | null = null
    const scope: CheckScope | null = check === 'check' ? 'all' : check === 'apps' ? 'remote' : null
    let answer: CheckAnswer = { own: [], problems: {} }
    let checking = false
    const ref = { hostId, id: botId }
    const read = readsFor(ref, agent, current)
    let view: BotToolsView = LOADING
    const setView = (next: BotToolsView) => {
      view = next
      setResult({ request, view })
    }
    // A tool added or edited elsewhere waits for Check again: starting its command is the owner's call.
    const show = (tools: BotTools): void => {
      const own = ownTools(tools)
      const missed = scope ? toolsToCheck(toolsChangedSince(answer.own, own), scope) : []
      setView({
        status: 'ready',
        tools,
        problems: { ...unconfirmed(missed, notChecked()), ...currentProblems(answer, own) },
        checking
      })
    }
    const watch = (list: ToolList): void => {
      void list.pending.then(
        (tools) => {
          if (!live || read.tools !== list) {
            return
          }
          // Host refreshes replace the list but keep the ongoing check.
          if (view.status === 'ready') {
            show(tools)
            return
          }
          const own = ownTools(tools)
          const starts =
            scope === 'all' ? own.length > 0 : scope && toolsToCheck(own, scope).length > 0
          if (!scope || !starts) {
            answer = { own, problems: {} }
            show(tools)
            return
          }
          const [held, letGo] = holdCheck(read, scope, own)
          release = letGo
          const toCheck = toolsToCheck(held.own, 'all')
          answer = { own: held.own, problems: unconfirmed(toCheck) }
          checking = true
          show(tools)
          // A check settles only the problems: the tools may have been read again since it started.
          const settle = (problems: Problems): void => {
            if (live && view.status === 'ready') {
              answer = { own: held.own, problems }
              checking = false
              show(view.tools)
            }
          }
          void held.problems.then(
            (problems) => settle(finishedProblems(problems)),
            () => settle(unconfirmed(toCheck, checkUnfinished()))
          )
        },
        (error: unknown) =>
          live &&
          view.status !== 'ready' &&
          list === read.tools &&
          setView({
            status: 'error',
            message: errorMessage(error)
          })
      )
    }
    const stopListening = onToolList(ref, watch)
    watch(read.tools)
    return () => {
      live = false
      stopListening()
      release?.()
    }
  }, [request])
  const passiveView = useMemo((): BotToolsView => {
    if (!list) {
      return LOADING
    }
    if (list instanceof Error) {
      return { status: 'error', message: list.message }
    }
    return finishedView(list, finished)
  }, [list, finished])
  const view = passive ? passiveView : result?.request === request ? result.view : LOADING
  const shown = useKeptWhileLoading(view, JSON.stringify([hostId, botId, agent, check]))
  return { view: shown, refreshing: shown !== view }
}

type RecheckPress = { problem: BotToolProblem | undefined; settled: boolean }

/** A row's own Check again, from the press to its result; checks started elsewhere stay silent. */
export function useBotToolRecheck(
  bot: BotRef & { agent: BotAgent },
  problem: BotToolProblem | undefined,
  checking: boolean
) {
  const [press, setPress] = useState<RecheckPress | null>(null)
  // The kept list shows the pressed problem itself until the new list replaces it.
  const busy = press !== null && !press.settled && (checking || press.problem === problem)
  if (press && !busy && (!press.settled || press.problem !== problem)) {
    setPress(press.settled ? null : { problem, settled: true })
  }
  return {
    busy,
    run: () => {
      setPress({ problem, settled: false })
      retryToolsFor(bot)
    },
    /** What the row's hidden status says; `line` is what it shows needing the owner or signed in. */
    status: (t: Translate, name: string, line: string | null, description: string): string => {
      if (busy) {
        return t('bots.toolApp.checking', 'Checking…')
      }
      if (!press) {
        return ''
      }
      if (line) {
        return line
      }
      // Only these agents' tools are really checked, so others don't claim to work.
      return bot.agent === 'claude' || bot.agent === 'codex'
        ? t('bots.toolApp.working', '{{name}} is working', { name })
        : description
    }
  }
}

export function readFinishedTools(bot: BotRef): BotToolsView {
  const agent = readBots().find((entry) => isSameBot(entry, bot))?.agent ?? null
  const read = finishedToolList(bot, agent)
  const tools = read.snapshot()
  return tools && !(tools instanceof Error) ? finishedView(tools, read.answer()) : LOADING
}
