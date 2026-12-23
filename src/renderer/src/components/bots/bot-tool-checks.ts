// What a bot's tools are and what is wrong with them, read on the host that runs it: the tools
// themselves cheaply, and a check that starts the servers only for readers that show it.
import { translate } from '@/i18n/i18n'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot, type BotRef } from '@/lib/bot-hosts'
import type { BotOwnTool, BotToolProblem, BotTools } from '../../../../shared/bot-tools'
import { subscribe, toolsRevision } from './bot-tools-revision'
import {
  currentProblems,
  finishedToolList,
  holdCheck,
  onToolList,
  readsFor,
  toolsChangedSince,
  toolsToCheck,
  type CheckAnswer,
  type CheckScope,
  type ToolList
} from './bot-tool-reads'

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
  | { status: 'ready'; tools: BotTools; problems: Record<string, BotToolProblem> }

const LOADING: BotToolsView = { status: 'loading' }

/**
 * What a reader learns of the tools' state. check: every server, as Tools shows them. apps: the URL
 * servers, only when the bot has one (the Connectors list). finished: a check someone else ran,
 * never starting one (badges, counts). none: the tools alone (Add to <bot>).
 */
export type BotToolsCheck = 'check' | 'apps' | 'finished' | 'none'

const noTools: BotOwnTool[] = []
const ownTools = (tools: BotTools): BotOwnTool[] => ('own' in tools ? tools.own : noTools)

const unconfirmed = (tools: readonly BotOwnTool[], detail?: string): Problems =>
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

// Readers of the same list share the checking state, including during a revision refresh.
type Checking = { eligible: BotOwnTool[]; problems: Problems }
const checkingTables = new WeakMap<readonly BotOwnTool[], Checking>()
function checking(own: readonly BotOwnTool[]): Checking {
  let table = checkingTables.get(own)
  if (!table) {
    const eligible = toolsToCheck(own, 'all')
    table = { eligible, problems: unconfirmed(eligible) }
    checkingTables.set(own, table)
  }
  return table
}

const noSubscription = () => () => {}

/**
 * The bot's tools, then what is wrong with them (a check starts the servers, so it comes later),
 * read again when the bot changes agent; null reads nothing.
 */
export function useBotTools(
  bot: BotRef | null,
  check: BotToolsCheck = 'check'
): { view: BotToolsView; refreshing: boolean } {
  const current = useSyncExternalStore(subscribe, toolsRevision)
  const agent = useBots(bot !== null).find((entry) => bot && isSameBot(entry, bot))?.agent ?? null
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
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
    passive?.subscribe ?? noSubscription,
    passive?.snapshot ?? (() => undefined)
  )
  const finished = useSyncExternalStore(subscribe, passive?.answer ?? (() => null))
  const [result, setResult] = useState<{ request: typeof request; view: BotToolsView }>()
  useEffect(() => {
    const { botId, hostId, agent, check } = request
    if (!botId || !hostId || check === 'finished') {
      return
    }
    let live = true
    let release: (() => void) | null = null
    const scope: CheckScope | null = check === 'check' ? 'all' : check === 'apps' ? 'remote' : null
    let answer: CheckAnswer = { own: [], problems: {} }
    const ref = { hostId, id: botId }
    const read = readsFor(ref, agent)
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
        problems: { ...unconfirmed(missed, notChecked()), ...currentProblems(answer, own) }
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
          const table = checking(held.own)
          answer = { own: held.own, problems: table.problems }
          show(tools)
          // A check settles only the problems: the tools may have been read again since it started.
          const settle = (problems: Problems): void => {
            if (live && view.status === 'ready') {
              answer = { own: held.own, problems }
              show(view.tools)
            }
          }
          void held.problems.then(
            (problems) => settle(finishedProblems(problems)),
            () => settle(unconfirmed(table.eligible, checkUnfinished()))
          )
        },
        (error: unknown) =>
          live &&
          view.status !== 'ready' &&
          list === read.tools &&
          setView({
            status: 'error',
            message: error instanceof Error ? error.message : String(error)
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
  // A change from this window reads again; meanwhile the same reader keeps its tools, so rows and
  // editors stay, and a check's problems show as checking until the new check runs.
  const kept =
    result?.request.botId === botId &&
    result.request.hostId === hostId &&
    result.request.agent === agent &&
    result.request.check === check
      ? result
      : undefined
  const refreshing = kept !== undefined && kept.request !== request
  const view = useMemo((): BotToolsView => {
    const shown = kept?.view ?? LOADING
    return refreshing && shown.status === 'ready' && check !== 'none'
      ? { ...shown, problems: checking(ownTools(shown.tools)).problems }
      : shown
  }, [kept, refreshing, check])
  if (passive) {
    return { view: passiveView, refreshing: false }
  }
  return { view, refreshing }
}

export function readFinishedTools(bot: BotRef): BotToolsView {
  const agent = readBots().find((entry) => isSameBot(entry, bot))?.agent ?? null
  const read = finishedToolList(bot, agent, toolsRevision())
  const tools = read.snapshot()
  return tools && !(tools instanceof Error) ? finishedView(tools, read.answer()) : LOADING
}
