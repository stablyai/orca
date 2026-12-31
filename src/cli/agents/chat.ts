import { HOSTS_BEFORE, isMethodMissing, isMethodUnknown } from '#shared/older-versions/hosts-before'
import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_CHAT_ID_PREFIX } from '#shared/bots/chats/bot-chat-row'
import { errorMessage } from '#shared/errors/error-message'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import type {
  ListUsageLimitContinuesResult,
  UsageLimitContinueCancelOutcome,
  UsageLimitContinueEntry
} from '#shared/rpc-contract/structured-agent-session/usage-limit-continue-params'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { oneLine } from '../workspaces/worktree-ps-format'

type CancelRow = {
  sessionId: string
  title: string | null
  bot?: string
  status: UsageLimitContinueCancelOutcome | 'error'
  reason?: string
}

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    // An empty --session must not fall back to this chat; the injected id is local-only.
    const rawSessionId =
      getPresentNonBlankStringFlag(flags, 'session') ??
      (client.isRemote ? undefined : readInjectedAgentSessionId())
    if (!rawSessionId) {
      throw new RuntimeClientError(
        'invalid_argument',
        client.isRemote
          ? 'Missing required --session: on a paired host, name the chat by its session id.'
          : 'Missing required --session: this is not running inside a chat, so name the chat by its session id.'
      )
    }
    // Accept copied chat tab IDs and the `orca_session_id:` address `orca agent list` prints.
    const reference = normalizeAgentReference(rawSessionId)
    const sessionId = parseOrcaSessionAddress(reference) ?? reference
    const result = await client
      .call('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  },
  'chat continues': async ({ flags, client, json }) => {
    const bot = getPresentNonBlankStringFlag(flags, 'bot')
    const result = await listContinues(client, bot)
    printResult(result, json, (value) => formatContinuesList(value, bot))
  },
  'chat continues cancel': async ({ flags, client, json }) => {
    const [hasIds, hasBot, hasAll] = [flags.has('id'), flags.has('bot'), flags.has('all')]
    if (Number(hasIds) + Number(hasBot) + Number(hasAll) !== 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass one or more chat IDs, --bot <name>, or --all (not a mix).'
      )
    }
    const ids = hasIds ? getPresentNonBlankRepeatedStringFlag(flags, 'id') : []
    const bot = hasBot ? getPresentNonBlankStringFlag(flags, 'bot') : undefined
    const listed = await listContinues(client, bot)
    const results: CancelRow[] = []
    const seen = new Set<string>()
    const fromList = new Set<string>()
    const cancelEntry = async (entry: UsageLimitContinueEntry) => {
      if (seen.has(entry.sessionId)) {
        return
      }
      seen.add(entry.sessionId)
      fromList.add(entry.orcaSessionId)
      const base = {
        sessionId: entry.orcaSessionId,
        title: entry.title,
        ...(entry.bot ? { bot: entry.bot } : {})
      }
      try {
        const { result } = await client.call('agentSession.cancelUsageLimitContinue', {
          sessionId: entry.sessionId,
          turnItemId: entry.turnItemId,
          resetsAt: entry.resetsAt
        })
        results.push({ ...base, status: result.outcome ?? 'cancelled' })
      } catch (error: unknown) {
        results.push({ ...base, status: 'error', reason: errorMessage(error) })
      }
    }
    if (hasIds) {
      const byId = new Map<string, UsageLimitContinueEntry>()
      for (const entry of listed.result.continues) {
        byId.set(entry.orcaSessionId, entry)
        byId.set(entry.sessionId, entry)
      }
      for (const rawId of ids) {
        const ref = normalizeAgentReference(rawId).trim()
        const bare = ref.startsWith(BOT_CHAT_ID_PREFIX) ? ref.slice(BOT_CHAT_ID_PREFIX.length) : ref
        const key = parseOrcaSessionAddress(bare) ?? bare
        const match = byId.get(key)
        if (match) {
          await cancelEntry(match)
        } else if (!seen.has(key)) {
          seen.add(key)
          results.push({ sessionId: rawId, title: null, status: 'not_scheduled' })
        }
      }
    } else {
      for (const entry of listed.result.continues) {
        await cancelEntry(entry)
      }
    }
    if (results.some((row) => row.status !== 'cancelled') || listed.result.incomplete) {
      process.exitCode = 1
    }
    const result = { results, ...(listed.result.incomplete ? { incomplete: true as const } : {}) }
    printResult({ ...listed, result }, json, (value) =>
      formatCancelResults(value.results, fromList, bot, value.incomplete)
    )
  }
}

async function listContinues(
  client: Parameters<CommandHandler>[0]['client'],
  bot: string | undefined
) {
  return client
    .call('agentSession.listUsageLimitContinues', bot ? { bot } : {})
    .catch((error: unknown) => {
      if (
        error instanceof RuntimeClientError &&
        (isMethodUnknown(error) || error.message === 'structured_agent_session_unsupported')
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host cannot list scheduled usage-limit continues yet. Update Orca on that host.'
        )
      }
      throw error
    })
}

const safe = (value: string | null | undefined) => {
  const flat = oneLine(value)
  return flat ? escapeTerminalControlCharacters(flat, true) : null
}

const emptyText = (bot?: string, incomplete?: true) =>
  incomplete
    ? 'No scheduled usage-limit continues found, but some chats could not be checked; try again.'
    : bot
      ? `No chats of ${safe(bot) ?? bot} waiting for a usage-limit reset.`
      : 'No chats waiting for a usage-limit reset.'

function formatContinuesList(
  { continues, incomplete }: ListUsageLimitContinuesResult,
  bot?: string,
  now = Date.now()
): string {
  if (continues.length === 0) {
    return emptyText(bot, incomplete)
  }
  const lines = continues.map((entry) => {
    const when =
      entry.continuesAt <= now
        ? 'due now'
        : `continues ${formatUsageLimitResetClock(entry.continuesAt, now)}`
    const place = safe(entry.bot ? `bot:${entry.bot}` : entry.workspace)
    const title = safe(entry.title)
    return [
      `${ORCA_SESSION_ADDRESS_PREFIX}${entry.orcaSessionId}`,
      when,
      ...(place ? [place] : []),
      entry.agent,
      ...(title ? [JSON.stringify(title)] : [])
    ].join('  ')
  })
  if (incomplete) {
    lines.push('Some chats could not be checked; run again in a moment.')
  }
  return lines.join('\n')
}

function formatCancelResults(
  results: CancelRow[],
  fromList: ReadonlySet<string>,
  bot?: string,
  incomplete?: true
): string {
  if (results.length === 0) {
    return emptyText(bot, incomplete)
  }
  const lines = results.map((row) => {
    const title = safe(row.title)
    const label = title ? `  ${JSON.stringify(title)}` : ''
    if (row.status === 'error') {
      return `Failed: ${safe(row.sessionId) ?? ''}${label}  ${safe(row.reason) ?? 'error'}`
    }
    if (row.status === 'cancelled') {
      return `Cancelled: ${ORCA_SESSION_ADDRESS_PREFIX}${row.sessionId}${label}`
    }
    return fromList.has(row.sessionId)
      ? `No longer scheduled: ${ORCA_SESSION_ADDRESS_PREFIX}${row.sessionId}${label}`
      : `Not scheduled: ${safe(row.sessionId) ?? ''}`
  })
  if (incomplete) {
    lines.push('Some chats could not be checked; run again in a moment.')
  }
  return lines.join('\n')
}

// The host answers with bare wire codes; say what they mean for this command.
function explainRenameRefusal(error: unknown, sessionId: string): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.message === 'agent_session_identity_required') {
    return new RuntimeClientError(
      'agent_session_identity_required',
      `No chat with session id ${sessionId} on this host.`
    )
  }
  if (
    error.message === 'structured_agent_session_unsupported' ||
    isMethodMissing(error, HOSTS_BEFORE.v1_4_241)
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot rename chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}
