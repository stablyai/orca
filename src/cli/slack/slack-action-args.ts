// Slack-specific CLI arguments (cards, search, scheduling, pin, canvas, lists); core verbs delegate to chat-app-cli.
import { randomUUID } from 'node:crypto'
import type { ConnectorActionArgs } from '#shared/connector-action-contract'
import { hasImpossibleLeadingDate } from '#shared/validation/calendar-date'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { coreChatActionArgs, readMessageText } from '../chat-apps/chat-app-cli'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

export { readMessageText }

function listItems(flags: HandlerContext['flags']): string[] {
  const items = getPresentNonBlankRepeatedStringFlag(flags, 'item').map((item) => item.trim())
  if (items.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'A list needs at least one --item.')
  }
  if (items.length > 50) {
    throw new RuntimeClientError('invalid_argument', 'A list takes at most 50 items at once.')
  }
  return items
}

const AHEAD = /^\+(\d+)([mhd])$/
const UNIT_SECONDS = { m: 60, h: 3_600, d: 86_400 } as const
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_AHEAD_SECONDS = 120 * 86_400
const MIN_AHEAD_SECONDS = 60

/** `--at` as the moment to post (epoch seconds): a while from now (+30m, +2h, +3d) or a time with
 *  its zone. Nothing when the flag is absent. */
export function scheduledFor(at: string | undefined, nowMs: number): { postAt?: number } {
  if (at === undefined) {
    return {}
  }
  const now = Math.floor(nowMs / 1000)
  const ahead = AHEAD.exec(at.trim())
  const unit = ahead?.[2]
  const postAt =
    ahead && (unit === 'm' || unit === 'h' || unit === 'd')
      ? now + Number(ahead[1]) * UNIT_SECONDS[unit]
      : ZONED.test(at.trim()) && !hasImpossibleLeadingDate(at.trim())
        ? Math.floor(Date.parse(at.trim()) / 1000)
        : Number.NaN
  if (!Number.isSafeInteger(postAt)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--at takes a while from now (+30m, +2h, +3d) or a time with its zone (2026-12-01T09:00:00-08:00).'
    )
  }
  if (postAt < now + MIN_AHEAD_SECONDS) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--at must be at least a minute from now. Leave it out to post now.'
    )
  }
  if (postAt > now + MAX_AHEAD_SECONDS) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Slack schedules a post at most 120 days ahead.'
    )
  }
  return { postAt }
}

export type SlackExtraVerb = 'pin' | 'canvas' | 'list' | 'scheduled'
export type SlackVerb =
  | 'find'
  | 'check'
  | 'read'
  | 'post'
  | 'react'
  | 'edit'
  | 'delete'
  | SlackExtraVerb

/** A new post that is a card; its optional text becomes the card's first block. */
export async function cardPostArgs(
  flags: HandlerContext['flags'],
  cwd: string
): Promise<ConnectorActionArgs> {
  const path = getRequiredStringFlag(flags, 'card-file')
  if (path === '-' && flags.get('text-file') === '-') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Only one of --card-file and --text-file can read from stdin.'
    )
  }
  const { readSlackCardFile, readSlackCardTextFile, withSlackCardText } =
    await import('./slack-card-file.js')
  const card = await readSlackCardFile(path, cwd)
  const text = await readMessageText(flags, cwd, false, readSlackCardTextFile)
  return {
    card: text === undefined ? card : withSlackCardText(card, text),
    postId: randomUUID()
  }
}

export async function actionArgs(
  verb: SlackVerb,
  flags: HandlerContext['flags'],
  cwd: string
): Promise<ConnectorActionArgs> {
  switch (verb) {
    case 'pin':
      return flags.get('remove') === true ? { remove: true as const } : {}
    case 'canvas':
      return {
        title: getRequiredStringFlag(flags, 'title'),
        text: await readMessageText(flags, cwd, true)
      }
    case 'list':
      return { title: getRequiredStringFlag(flags, 'title'), items: listItems(flags) }
    case 'scheduled': {
      const cancel = getOptionalStringFlagAllowingEmpty(flags, 'cancel')
      if (cancel !== undefined && !cancel.trim()) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--cancel takes the id `orca slack scheduled <place>` lists.'
        )
      }
      return cancel ? { cancel: cancel.trim() } : {}
    }
    case 'post': {
      if (flags.has('card-file')) {
        if (flags.has('at')) {
          throw new RuntimeClientError('invalid_argument', '--card-file cannot be used with --at.')
        }
        return await cardPostArgs(flags, cwd)
      }
      return {
        ...(await coreChatActionArgs('post', flags, cwd)),
        ...scheduledFor(getOptionalStringFlagAllowingEmpty(flags, 'at'), Date.now())
      }
    }
    case 'find': {
      const base = await coreChatActionArgs('find', flags, cwd)
      const text = getPresentNonBlankStringFlag(flags, 'search')
      if (flags.has('limit') && !text) {
        throw new RuntimeClientError('invalid_argument', '--limit requires --search.')
      }
      const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
      return {
        ...base,
        ...(text ? { search: { text }, ...(limit ? { limit } : {}) } : {})
      }
    }
    case 'check':
    case 'read':
    case 'react':
    case 'edit':
    case 'delete':
      return coreChatActionArgs(verb, flags, cwd)
  }
}
