// The shapes a bot's tool check and its readers share, and the unconfirmed rows a reader shows.
import type { BotOwnTool, BotToolProblem, BotTools } from '../../../../shared/bot-tools'

export type Problems = Record<string, BotToolProblem>

/** One check of the bot's servers, kept while some reader shows it; the last to go stops it.
 *  `requestId` is this window's own request, so stopping it leaves other windows' checks running. */
export type Check = {
  problems: Promise<Problems>
  settled: Problems | null
  users: number
  done: boolean
  requestId: string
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

// While a check runs, a tool Orca signs in to or whose key is missing shows its own state; one the
// check couldn't finish (`detail`) is unconfirmed whoever signs it in: its grant stays, whether it starts isn't known.
export const unconfirmed = (tools: readonly BotOwnTool[], detail?: string): Problems =>
  Object.fromEntries(
    tools
      .filter((tool) => detail !== undefined || (!tool.signIn && !tool.keyMissing))
      .map((tool) => [tool.name, { kind: 'unconfirmed' as const, ...(detail ? { detail } : {}) }])
  )
