import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getPresentStringFlag } from '../arguments/flags'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { ago, oneLine } from '../workspaces/worktree-ps-format'
import { errorMessage } from '#shared/errors/error-message'
import type { ListedSuggestion } from '#shared/rpc-contract/bots-look-around-params'
import { callBots, findBot } from './bot-client'

export type DismissOutcome =
  | 'dismissed'
  | 'already-resolved'
  | 'not-found'
  | 'ambiguous-prefix'
  | 'failed'
  | 'not-attempted'

export type DismissResult = {
  id: string
  outcome: DismissOutcome
  suggestionId?: string
  botName?: string
  title?: string
  status?: ListedSuggestion['status']
  error?: string
}

/** Shorter prefixes are too easy to match by accident. */
const MIN_PREFIX = 4

/** An exact id wins; otherwise the id must be a prefix of exactly one listed suggestion. */
export function matchSuggestion(
  listed: readonly ListedSuggestion[],
  id: string
): ListedSuggestion | 'not-found' | 'ambiguous-prefix' {
  const exact = listed.find((entry) => entry.id === id)
  if (exact) {
    return exact
  }
  const matches = id.length < MIN_PREFIX ? [] : listed.filter((entry) => entry.id.startsWith(id))
  return matches.length === 1 ? matches[0] : matches.length === 0 ? 'not-found' : 'ambiguous-prefix'
}

// bots.suggestions.dismiss refusals that mean the suggestion already left open.
const ALREADY_RESOLVED = new Set(['already_started', 'already_dismissed', 'no_longer_listed'])

async function dismissOne(
  client: HandlerContext['client'],
  listed: readonly ListedSuggestion[],
  id: string
): Promise<DismissResult> {
  const match = matchSuggestion(listed, id)
  if (typeof match === 'string') {
    return { id, outcome: match }
  }
  const found = { id, suggestionId: match.id, botName: match.botName, title: match.title }
  if (match.status !== 'open') {
    return { ...found, outcome: 'already-resolved', status: match.status }
  }
  try {
    await callBots(client, 'bots.suggestions.dismiss', {
      botId: match.botId,
      suggestionId: match.id
    })
    return { ...found, outcome: 'dismissed' }
  } catch (error) {
    if (error instanceof RuntimeClientError && ALREADY_RESOLVED.has(error.message)) {
      return { ...found, outcome: 'already-resolved' }
    }
    // The suggestion, or its bot, went after the listing.
    if (
      error instanceof RuntimeClientError &&
      (error.message === 'not_found' || error.message === 'bot_not_found')
    ) {
      return { ...found, outcome: 'not-found' }
    }
    throw error
  }
}

function formatListed(suggestions: readonly ListedSuggestion[], withStatus: boolean): string {
  if (suggestions.length === 0) {
    return 'No suggestions.'
  }
  const now = Date.now()
  return suggestions
    .map((entry) =>
      [
        entry.id.slice(0, 8),
        entry.botName,
        ago(entry.createdAt, now),
        withStatus ? `[${entry.status}]` : null,
        oneLine(entry.title)
      ]
        .filter((part) => part !== null)
        .join(' ')
    )
    .join('\n')
}

function formatDismissed(results: readonly DismissResult[]): string {
  return results
    .map((entry) => {
      const what = entry.title ? ` ${entry.suggestionId?.slice(0, 8)} ${oneLine(entry.title)}` : ''
      const status = entry.status ? ` (${entry.status})` : ''
      const error = entry.error ? `: ${entry.error}` : ''
      return `${entry.id}: ${entry.outcome}${status}${what}${error}`
    })
    .join('\n')
}

async function botScope(context: HandlerContext): Promise<{ botId: string } | { all: true }> {
  const selector = getPresentStringFlag(context.flags, 'bot')
  return selector ? { botId: (await findBot(context.client, selector)).id } : { all: true }
}

export const BOT_SUGGESTIONS_HANDLERS: Record<string, CommandHandler> = {
  'bot suggestions list': async (context) => {
    const { flags, client, json } = context
    const selector = getPresentStringFlag(flags, 'bot')
    const all = flags.get('all') === true
    if (selector && all) {
      throw new RuntimeClientError('invalid_argument', 'Use --bot or --all, not both')
    }
    const status = getPresentStringFlag(flags, 'status')
    const result = await callBots<'bots.suggestions.list', Record<string, unknown>>(
      client,
      'bots.suggestions.list',
      {
        ...callerChat(),
        ...(selector ? { botId: (await findBot(client, selector)).id } : {}),
        ...(all ? { all: true } : {}),
        ...(status ? { status } : {})
      }
    )
    printResult(result, json, (value) =>
      formatListed(value.suggestions, status !== undefined && status !== 'open')
    )
  },
  'bot suggestions dismiss': async (context) => {
    const { flags, client, json } = context
    // Empty ids stay, so a blank argument reads as not found rather than vanishing.
    const raw = flags.get('id')
    const ids = typeof raw === 'string' ? raw.split(REPEATED_FLAG_SEPARATOR) : []
    if (ids.length === 0) {
      throw new RuntimeClientError('invalid_argument', 'Name at least one suggestion id')
    }
    // Every status, so an id already resolved reads as such rather than as not found.
    const listing = await callBots(client, 'bots.suggestions.list', {
      ...(await botScope(context)),
      status: 'all'
    })
    const results: DismissResult[] = []
    for (const [index, id] of ids.entries()) {
      try {
        results.push(await dismissOne(client, listing.result.suggestions, id))
      } catch (error) {
        // Stop, but still report the ones already dismissed.
        results.push({
          id,
          outcome: 'failed',
          error: errorMessage(error)
        })
        results.push(
          ...ids.slice(index + 1).map((rest) => ({ id: rest, outcome: 'not-attempted' as const }))
        )
        break
      }
    }
    printResult({ ...listing, result: { results } }, json, (value) =>
      formatDismissed(value.results)
    )
    if (
      results.some((entry) => entry.outcome !== 'dismissed' && entry.outcome !== 'already-resolved')
    ) {
      process.exitCode = 1
    }
  }
}
