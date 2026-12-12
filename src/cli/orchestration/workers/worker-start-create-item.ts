// Input validation and bot-item RPC helpers for `--create-item-*` flags on `worker-start`.
import { BOT_ITEM_LIMITS, type BotItem } from '../../../shared/bots/bot-items'
import { readTextOrFileFlag } from '../../arguments/command-body-input'
import { getOptionalStringFlag } from '../../arguments/flags'
import { callerChat } from '../../automations/automation-caller-chat'
import { callBots } from '../../bots/bot'
import type { BotItemShowView, BotItemWriteView } from '../../bots/bot-items-format'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  isUncertainWorkerStartError,
  type CreatedItemFailureOutcome
} from './worker-start-create-item-recovery'

export {
  augmentWorkerStartErrorWithCreatedItem,
  buildCreatedBotItemReceipt,
  isUncertainWorkerStartError,
  replaceCreateItemFlagsWithItem
} from './worker-start-create-item-recovery'

export type CreateItemWorkerStartInput = {
  title: string
  doneMeans: string
  description?: string
}

const CREATE_ITEM_FLAG_NAMES = [
  'create-item-title',
  'create-item-done-means',
  'create-item-done-means-file',
  'create-item-description',
  'create-item-description-file'
] as const

const VALID_SETUP_VALUES = new Set(['run', 'skip', 'inherit'])

export function assertSingleStdinFileFlag(flags: Map<string, string | boolean>): void {
  const stdinFlags = [
    'spec-file',
    'create-item-done-means-file',
    'create-item-description-file'
  ].filter((name) => flags.get(name) === '-')
  if (stdinFlags.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Only one flag can read from stdin (-): ${stdinFlags.map((flag) => `--${flag}`).join(', ')}`
    )
  }
}

/**
 * Validates all `--create-item-*` flags and mutually exclusive `worker-start` inputs up front
 * before any RPC creates a bot item. Returns undefined when no `--create-item-*` flag was passed.
 */
export async function parseCreateItemWorkerStartFlags(
  flags: Map<string, string | boolean>,
  cwd: string,
  parsedWorkerInputs: {
    task?: string
    spec?: string
    retryOf?: string
    on?: string
    setup?: string
  }
): Promise<CreateItemWorkerStartInput | undefined> {
  const wantsCreateItem = CREATE_ITEM_FLAG_NAMES.some((name) => flags.has(name))
  if (!wantsCreateItem) {
    return undefined
  }
  if (flags.has('item')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--item cannot be combined with --create-item-* flags.'
    )
  }
  if (parsedWorkerInputs.on) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--create-item-* can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied."
    )
  }
  if (flags.has('retry-request')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--create-item-* cannot be combined with --retry-request; retry with --item <n> and --retry-request <id> to avoid creating a duplicate item.'
    )
  }
  assertSingleStdinFileFlag(flags)

  const rawTitle = getOptionalStringFlag(flags, 'create-item-title')
  const title = rawTitle?.trim() ?? ''
  if (!title) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--create-item-title is required and cannot be empty when creating a bot item with worker-start.'
    )
  }
  if (title.length > BOT_ITEM_LIMITS.title) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--create-item-title must be at most ${BOT_ITEM_LIMITS.title} characters.`
    )
  }

  const rawDoneMeans = await readTextOrFileFlag(flags, cwd, 'create-item-done-means', false)
  const doneMeans = rawDoneMeans?.trim() ?? ''
  if (!doneMeans) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--create-item-done-means is required and cannot be empty when creating a bot item with worker-start.'
    )
  }
  if (doneMeans.length > BOT_ITEM_LIMITS.doneMeans) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--create-item-done-means must be at most ${BOT_ITEM_LIMITS.doneMeans} characters.`
    )
  }

  const description = await readTextOrFileFlag(flags, cwd, 'create-item-description', false)
  if (description !== undefined && description.length > BOT_ITEM_LIMITS.description) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--create-item-description must be at most ${BOT_ITEM_LIMITS.description} characters.`
    )
  }

  const { task, spec, retryOf, setup } = parsedWorkerInputs
  if (!task && !spec) {
    throw new RuntimeClientError('invalid_argument', 'Missing --task or --spec')
  }
  if (task && spec) {
    throw new RuntimeClientError('invalid_argument', '--task and --spec are mutually exclusive')
  }
  if (retryOf && spec) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--retry-of needs --task <task_id> naming the failed Task; --spec creates a new one'
    )
  }
  if (setup !== undefined && !VALID_SETUP_VALUES.has(setup)) {
    throw new RuntimeClientError('invalid_argument', '--setup must be run, skip, or inherit')
  }

  return {
    title,
    doneMeans,
    ...(description !== undefined ? { description } : {})
  }
}

export async function createBotItemForWorkerStart(
  client: RuntimeClient,
  input: CreateItemWorkerStartInput
): Promise<BotItem> {
  const response = await callBots<BotItemWriteView>(client, 'bots.items.add', {
    ...callerChat(),
    title: input.title,
    doneMeans: input.doneMeans,
    ...(input.description !== undefined ? { description: input.description } : {})
  })
  return response.result.item
}

const RETAINED_ITEM_REFRESH_TIMEOUT_MS = 5_000

/**
 * Refreshes a retained item's current status after an uncertain start so a host-linked item
 * moved to `working` is not reported as `planned`; falls back to `unconfirmed` if unreadable.
 */
export async function refreshRetainedBotItemStatus(
  client: RuntimeClient,
  item: BotItem
): Promise<string> {
  try {
    const response = await client.call<BotItemShowView>(
      'bots.items.show',
      { ...callerChat(), item: String(item.number) },
      { timeoutMs: RETAINED_ITEM_REFRESH_TIMEOUT_MS }
    )
    const status = response.result?.item?.status
    if (!status) {
      return 'unconfirmed'
    }
    return status === 'working' ? 'in_progress' : status
  } catch {
    return 'unconfirmed'
  }
}

/**
 * Cancels the newly created item without `--force` so the host close-guard still refuses
 * cancellation if a live worker was linked before the error surfaced.
 */
export async function cancelCreatedBotItemAfterStartFailure(
  client: RuntimeClient,
  item: BotItem
): Promise<
  Extract<CreatedItemFailureOutcome, { canceled: boolean } | { cancelUnconfirmed: true }>
> {
  try {
    await callBots<BotItemWriteView>(client, 'bots.items.cancel', {
      ...callerChat(),
      item: String(item.number),
      reason: 'Worker start failed before launch.'
    })
    return { canceled: true }
  } catch (error) {
    const cancelError = error instanceof Error ? error.message : String(error)
    if (!isUncertainWorkerStartError(error)) {
      return { canceled: false, cancelError }
    }
    const status = await refreshRetainedBotItemStatus(client, item)
    if (status === 'canceled') {
      return { canceled: true }
    }
    if (status === 'unconfirmed' || status === 'done') {
      return { cancelUnconfirmed: true, cancelError, status }
    }
    return { canceled: false, cancelError, status }
  }
}
