// Private build only: how `orca cloud bots …` reads its selectors (a bot by id or name, a run by id
// or link, an idempotency key) and which team its credentials act for.
import { randomUUID } from 'node:crypto'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  parseRunReference,
  type RunReference
} from '../../shared/cloud-bots-gateway/cloud-bots-run-reference'
import type { Gateway } from './cloud-bots-gateway'
import type { CloudMe } from './cloud-format'
import { cloudClient, type CloudHandlerDeps } from './cloud-operations'

const BOT_ID = /^cb_[0-9a-f]{24}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/

export async function resolveBotId(api: Gateway, selector: string): Promise<string> {
  if (BOT_ID.test(selector)) {
    return selector
  }
  const { bots } = await api.call('listBots', {})
  const matches = bots.filter((bot) => bot.name === selector)
  if (matches.length === 1) {
    return matches[0].botId
  }
  if (matches.length === 0) {
    throw new RuntimeClientError(
      'cloud_not_found',
      `No cloud bot named "${selector}" that you can use.`,
      {
        nextSteps: ['Run `orca cloud bots list` and pass the bot id (cb_…).']
      }
    )
  }
  throw new RuntimeClientError(
    'selector_ambiguous',
    `${matches.length} bots are named "${selector}". Pass the id instead.`,
    {
      choices: matches.map((bot) => ({ id: bot.botId, name: bot.name }))
    }
  )
}

/**
 * `<run>` as the person typed it: a run id (cbr_…) or a run link. Checked before any request; a
 * link resolves later through resolveRunId.
 */
export function runReferenceFlag(flags: Map<string, string | boolean>, name: string): RunReference {
  const reference = parseRunReference(getRequiredStringFlag(flags, name))
  if (!reference) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${name} must be a run id (cbr_…) from \`orca cloud bots runs\`, or a run link (orca://cloud-bots/link?t=… or a Slack …/cb/… link).`,
      { field: name }
    )
  }
  return reference
}

/**
 * The run a reference names. A link resolves through the same C1 route the desktop uses, which
 * checks `inspect`; an unknown, revoked or unauthorized link is `cloud_not_found`, as a run id is
 * (cloudBotsError maps the route's capability_required to not found).
 */
export async function resolveRunId(api: Gateway, reference: RunReference): Promise<string> {
  if (reference.kind === 'run') {
    return reference.runId
  }
  return (await api.call('resolveRunLink', { token: reference.token })).runId
}

/**
 * The team these credentials act for, from the control plane's /v1/me, added to --json so a script
 * sees which team a run resolved in (the desktop's x-orca-org). Null when it can't be read; the
 * command itself never fails on it.
 */
export async function teamOf(deps: CloudHandlerDeps): Promise<{ orgId: string | null } | null> {
  const me = await meOf(deps)
  return me ? { orgId: me.orgId } : null
}

/** Who these credentials act for (/v1/me), or null when it can't be read. */
export async function meOf(deps: CloudHandlerDeps): Promise<CloudMe | null> {
  try {
    return await cloudClient(deps).request<CloudMe>('GET', '/v1/me', { timeoutMs: 10_000 })
  } catch {
    return null
  }
}

/** A --json result with the team added; human output is unchanged. */
export async function withTeam<T extends object>(
  deps: CloudHandlerDeps,
  json: boolean,
  value: T
): Promise<T> {
  return json ? { ...value, team: await teamOf(deps) } : value
}

export function requestIdFlag(flags: Map<string, string | boolean>): string {
  const value = getOptionalStringFlag(flags, 'idempotency-key')
  if (value === undefined) {
    return randomUUID()
  }
  if (!REQUEST_ID.test(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--idempotency-key must be 8-64 letters, digits, - or _.',
      { field: 'idempotency-key' }
    )
  }
  return value
}
