// What a bot's tools are and what is wrong with them, read on the host that runs it: the tools
// themselves cheaply, and a check that starts the servers only for readers that show it.
import { translate } from '@/i18n/i18n'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey, isSameBot, type BotRef } from '@/lib/bot-hosts'
import { isBotAppTool } from '../../../../shared/bots/bot-connector-entries'
import type { BotOwnTool, BotToolProblem, BotTools } from '../../../../shared/bot-tools'
import { subscribe } from './bot-tools-revision'
import {
  finishedToolList,
  holdCheck,
  onToolList,
  readsFor,
  toolRevisionFor,
  type ToolList,
  type CheckScope
} from './bot-tool-reads'

type Problems = Record<string, BotToolProblem>

const checkUnfinished = (): string =>
  translate('bots.tools.checkUnfinished', 'The check did not finish. Check again to retry.')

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

/** An app whose state its agent's CLI reports; one Orca signs in to or whose key is missing is known without a check. */
const checkedApp = (tool: BotOwnTool): boolean =>
  isBotAppTool(tool) && !tool.signIn && !tool.keyMissing

// A tool Orca signs in to or whose key is missing isn't checked: its state is already known, so it is never unconfirmed.
const unconfirmed = (tools: readonly BotOwnTool[], detail?: string): Problems =>
  Object.fromEntries(
    tools
      .filter((tool) => !tool.signIn && !tool.keyMissing)
      .map((tool) => [tool.name, { kind: 'unconfirmed' as const, ...(detail ? { detail } : {}) }])
  )

const noSubscription = () => () => {}

/**
 * The bot's tools, then what is wrong with them (a check starts the servers, so it comes later),
 * read again when the bot changes agent; null reads nothing.
 */
export function useBotTools(
  bot: BotRef | null,
  check: BotToolsCheck = 'check'
): { view: BotToolsView } {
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
    passive?.subscribe ?? noSubscription,
    passive?.snapshot ?? (() => undefined)
  )
  const problems = useSyncExternalStore(subscribe, passive?.problems ?? (() => null))
  const [result, setResult] = useState<{ request: typeof request; view: BotToolsView }>()
  useEffect(() => {
    const { botId, hostId, agent, check } = request
    if (!botId || !hostId || check === 'finished') {
      return
    }
    let live = true
    let release: (() => void) | null = null
    const ref = { hostId, id: botId }
    const read = readsFor(ref, agent)
    let view: BotToolsView = LOADING
    const setView = (next: BotToolsView) => {
      view = next
      setResult({ request, view })
    }
    const watch = (list: ToolList): void => {
      void list.pending.then(
        (tools) => {
          if (!live || read.tools !== list) {
            return
          }
          // Host refreshes replace the list but keep the ongoing check.
          if (view.status === 'ready') {
            setView({ ...view, tools })
            return
          }
          const own = 'own' in tools ? tools.own : []
          const scope: CheckScope | null =
            check === 'check' && own.length > 0
              ? 'all'
              : check === 'apps' && own.some(checkedApp)
                ? 'remote'
                : null
          if (!scope) {
            setView({
              status: 'ready',
              tools,
              problems: {}
            })
            return
          }
          setView({ status: 'ready', tools, problems: unconfirmed(own) })
          const [held, letGo] = holdCheck(read, scope)
          release = letGo
          // A check settles only the problems: the tools may have been read again since it started.
          const showProblems = (problems: Problems): void => {
            if (live && view.status === 'ready') {
              setView({ ...view, problems })
            }
          }
          void held.problems.then(
            (problems) => showProblems(finishedProblems(problems)),
            () => showProblems(unconfirmed(own, checkUnfinished()))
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
    return { status: 'ready', tools: list, problems: finishedProblems(problems ?? {}) }
  }, [list, problems])
  if (passive) {
    return { view: passiveView }
  }
  return { view: result?.request === request ? result.view : LOADING }
}

export function readFinishedTools(bot: BotRef): BotToolsView {
  const agent = readBots().find((entry) => isSameBot(entry, bot))?.agent ?? null
  const read = finishedToolList(bot, agent)
  const tools = read.snapshot()
  return tools && !(tools instanceof Error)
    ? { status: 'ready', tools, problems: finishedProblems(read.problems() ?? {}) }
    : LOADING
}
