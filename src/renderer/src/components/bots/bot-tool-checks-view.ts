// The shapes a bot's tool check and its readers share, and the unconfirmed rows a reader shows.
import type { BotOwnTool, BotToolProblem, BotTools } from '../../../../shared/bot-tools'
import { isBotAppTool } from '../../../../shared/bots/bot-connector-entries'
import { isBotUrlTool } from '../../../../shared/bots/bot-tool-labels'

export type Problems = Record<string, BotToolProblem>

/** all: every server, as Tools shows them; remote: the URL servers only, so no command starts. */
export type CheckScope = 'all' | 'remote'

/** One check of the bot's servers, kept while some reader shows it; the last to go stops it.
 *  `requestId` is this window's own request, so stopping it leaves other windows' checks running. */
export type Check = {
  problems: Promise<Problems>
  settled: Problems | null
  users: number
  done: boolean
  requestId: string
  checkedTools: ReadonlySet<string>
}

export type BotToolsView =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; tools: BotTools; problems: Record<string, BotToolProblem> }

export const LOADING: BotToolsView = { status: 'loading' }

/**
 * What a reader learns of the tools' state. check: every server, as Tools shows them. apps: the URL
 * servers, only when the bot has one (the Connectors list). finished: a check someone else ran,
 * never starting one (badges, counts). none: the tools alone (Add to <bot>).
 */
export type BotToolsCheck = 'check' | 'apps' | 'finished' | 'none'

export function checkScopeFor(own: readonly BotOwnTool[], check: BotToolsCheck): CheckScope | null {
  return check === 'check' && own.length > 0
    ? 'all'
    : // An app Orca signs in to is checked too: its name can be taken in the agent's config.
      // One whose key is missing isn't: its state is already known.
      check === 'apps' && own.some((tool) => isBotAppTool(tool) && !tool.keyMissing)
      ? 'remote'
      : null
}

export const checkedToolNames = (
  own: readonly BotOwnTool[],
  scope: CheckScope
): ReadonlySet<string> =>
  new Set(
    own
      .filter((tool) => !tool.keyMissing && (scope === 'all' || isBotUrlTool(tool)))
      .map((tool) => tool.name)
  )

/** A finished check of the bot's servers, without starting one: the widest that has finished. */
export function finishedCheck(checks: Partial<Record<CheckScope, Check>>): Check | null {
  const all = checks.all
  if (all?.settled) {
    return all
  }
  const remote = checks.remote
  return remote?.settled ? remote : null
}

// While a check runs, a tool Orca signs in to or whose key is missing shows its own state; one the
// check couldn't finish (`detail`) is unconfirmed whoever signs it in: its grant stays, whether it starts isn't known.
export const unconfirmed = (tools: readonly BotOwnTool[], detail?: string): Problems =>
  Object.fromEntries(
    tools
      .filter((tool) => detail !== undefined || (!tool.signIn && !tool.keyMissing))
      .map((tool) => [tool.name, { kind: 'unconfirmed' as const, ...(detail ? { detail } : {}) }])
  )
