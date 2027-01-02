import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { botOfTypedName, type BotRosterEntry } from '#shared/bot-roster'
import { BOTS_LESSONS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  BOT_SHARED_LESSON_LIMITS,
  BOT_SHARED_LESSON_STATUSES,
  isBotSharedLessonStatus,
  type BotSharedLessonStatus
} from '#shared/bots/lessons/bot-shared-lesson'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { readTextOrFileFlag, refuseWhitespaceOnlyText } from '../arguments/command-body-input'
import {
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredNonBlankStringFlag
} from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot-client'
import { formatBotLessonDetail, formatBotLessonsList } from './bot-lessons-format'

type BotLessonsMethod =
  | 'bots.lessons.propose'
  | 'bots.lessons.list'
  | 'bots.lessons.get'
  | 'bots.lessons.approve'
  | 'bots.lessons.decline'
  | 'bots.lessons.update'
  | 'bots.lessons.withdraw'

export type BotLessonsTransport = {
  getCapabilities: () => Promise<readonly string[]>
  listRoster: () => Promise<readonly BotRosterEntry[]>
  call: <M extends BotLessonsMethod>(
    method: M,
    params: RpcSendParams<M>
  ) => Promise<RuntimeRpcSuccess<Pick<RpcResultByMethod, BotLessonsMethod>[M]>>
}

export type BotLessonsRunContext = {
  flags: Map<string, string | boolean>
  cwd: string
  json: boolean
  transport: BotLessonsTransport
}

function transportFromClient(client: HandlerContext['client']): BotLessonsTransport {
  return {
    getCapabilities: async () => {
      const status = await client.call<RpcResultByMethod['status.get']>('status.get')
      return status.result.capabilities ?? []
    },
    listRoster: async () => {
      const response = await callBots(client, 'bots.roster', {
        ...callerChat(),
        withoutChats: true
      })
      return response.result.bots
    },
    call: (method, params) => callBots(client, method, params)
  }
}

function lessonCallerFields(): { botToken?: string; callerSessionId?: string } {
  const botToken = readInjectedBotToken()
  return {
    ...callerChat(),
    ...(botToken ? { botToken } : {})
  }
}

async function assertBotLessonsSupported(transport: BotLessonsTransport): Promise<void> {
  const capabilities = await transport.getCapabilities()
  if (!capabilities.includes(BOTS_LESSONS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host does not support shared bot lessons yet. Update Orca and try again.'
    )
  }
}

function resolveBotSelector(roster: readonly BotRosterEntry[], selector: string): string {
  const found = botOfTypedName(roster, selector)
  if (!found) {
    throw new RuntimeClientError('invalid_argument', `No bot named ${selector}`)
  }
  return found.id
}

function resolveBotSelectors(
  roster: readonly BotRosterEntry[],
  selectors: readonly string[]
): string[] {
  return selectors.map((selector) => resolveBotSelector(roster, selector))
}

function botNameMap(roster: readonly BotRosterEntry[]): Map<string, string> {
  return new Map(roster.map((entry) => [entry.id, entry.name]))
}

function requireLessonId(flags: Map<string, string | boolean>): string {
  const value = getPresentNonBlankStringFlag(flags, 'lesson-id')
  if (!value) {
    throw new RuntimeClientError('invalid_argument', 'Missing <lessonId>')
  }
  return value
}

function parseOptionalStatus(
  flags: Map<string, string | boolean>
): BotSharedLessonStatus | undefined {
  const raw = getPresentNonBlankStringFlag(flags, 'status')
  if (raw === undefined) {
    return undefined
  }
  if (!isBotSharedLessonStatus(raw)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--status must be one of: ${BOT_SHARED_LESSON_STATUSES.join(', ')}`
    )
  }
  return raw
}

async function readLessonBodyFlag(
  flags: Map<string, string | boolean>,
  cwd: string,
  required: boolean
): Promise<string | undefined> {
  refuseWhitespaceOnlyText(flags, 'body')
  const body = await readTextOrFileFlag(flags, cwd, 'body', required)
  if (body === undefined) {
    return undefined
  }
  if (!body.trim()) {
    throw new RuntimeClientError('invalid_argument', 'Missing --body or --body-file')
  }
  if (body.trim().length > BOT_SHARED_LESSON_LIMITS.body) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Lesson body must be at most ${BOT_SHARED_LESSON_LIMITS.body} characters`
    )
  }
  return body
}

export const BOT_LESSONS_RUNNERS: Record<string, (ctx: BotLessonsRunContext) => Promise<void>> = {
  'bot lessons propose': async ({ flags, transport, json, cwd }) => {
    const title = getRequiredNonBlankStringFlag(flags, 'title').trim()
    const whenToUse = getRequiredNonBlankStringFlag(flags, 'when').trim()
    const body = await readLessonBodyFlag(flags, cwd, true)
    const forBots = getPresentNonBlankRepeatedStringFlag(flags, 'for-bot')
    const sourceBotSelector = getPresentNonBlankStringFlag(flags, 'source-bot')
    const sourceTask = getPresentNonBlankStringFlag(flags, 'task')
    const sourceItemId = getPresentNonBlankStringFlag(flags, 'item')
    await assertBotLessonsSupported(transport)

    const needsRoster = forBots.length > 0 || sourceBotSelector !== undefined
    const roster = needsRoster ? await transport.listRoster() : []
    const targetBotIds = forBots.length > 0 ? resolveBotSelectors(roster, forBots) : undefined
    const sourceBotId = sourceBotSelector
      ? resolveBotSelector(roster, sourceBotSelector)
      : undefined

    const params: RpcSendParams<'bots.lessons.propose'> = {
      title,
      whenToUse,
      body: body ?? '',
      ...(targetBotIds ? { targetBotIds } : {}),
      ...(sourceBotId ? { sourceBotId } : {}),
      ...(sourceTask ? { sourceTask } : {}),
      ...(sourceItemId ? { sourceItemId } : {}),
      ...lessonCallerFields()
    }
    const result = await transport.call('bots.lessons.propose', params)
    printResult(
      result,
      json,
      ({ lesson }) =>
        `Proposed shared lesson ${lesson.id} (${lesson.title}). Waiting for owner approval.`
    )
  },

  'bot lessons list': async ({ flags, transport, json }) => {
    const status = parseOptionalStatus(flags)
    const botSelector = getPresentNonBlankStringFlag(flags, 'bot')
    const sourceBotSelector = getPresentNonBlankStringFlag(flags, 'source-bot')
    await assertBotLessonsSupported(transport)

    const roster = await transport.listRoster()
    const targetBotId = botSelector ? resolveBotSelector(roster, botSelector) : undefined
    const sourceBotId = sourceBotSelector
      ? resolveBotSelector(roster, sourceBotSelector)
      : undefined

    const result = await transport.call('bots.lessons.list', {
      ...(status ? { status } : {}),
      ...(targetBotId ? { targetBotId } : {}),
      ...(sourceBotId ? { sourceBotId } : {}),
      ...lessonCallerFields()
    })
    printResult(result, json, ({ lessons }) => formatBotLessonsList(lessons, botNameMap(roster)))
  },

  'bot lessons get': async ({ flags, transport, json }) => {
    const lessonId = requireLessonId(flags)
    await assertBotLessonsSupported(transport)
    const roster = json ? [] : await transport.listRoster()
    const result = await transport.call('bots.lessons.get', {
      lessonId,
      ...lessonCallerFields()
    })
    printResult(result, json, ({ lesson }) => formatBotLessonDetail(lesson, botNameMap(roster)))
  },

  'bot lessons approve': async ({ flags, transport, json, cwd }) => {
    const lessonId = requireLessonId(flags)
    const forBots = getPresentNonBlankRepeatedStringFlag(flags, 'for-bot')
    if (forBots.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass at least one --for-bot <id-or-name> to approve a lesson'
      )
    }
    const title = getPresentNonBlankStringFlag(flags, 'title')
    const whenToUse = getPresentNonBlankStringFlag(flags, 'when')
    const body = await readLessonBodyFlag(flags, cwd, false)
    await assertBotLessonsSupported(transport)

    const roster = await transport.listRoster()
    const targetBotIds = resolveBotSelectors(roster, forBots)
    const result = await transport.call('bots.lessons.approve', {
      lessonId,
      targetBotIds,
      ...(title ? { title } : {}),
      ...(whenToUse ? { whenToUse } : {}),
      ...(body !== undefined ? { body } : {}),
      ...lessonCallerFields()
    })
    printResult(result, json, ({ lesson }) => {
      const names = botNameMap(roster)
      const bots = lesson.targetBotIds.map((id) => names.get(id) ?? id).join(', ')
      return `Approved shared lesson ${lesson.id} for ${bots}.`
    })
  },

  'bot lessons decline': async ({ flags, transport, json }) => {
    const lessonId = requireLessonId(flags)
    await assertBotLessonsSupported(transport)
    const result = await transport.call('bots.lessons.decline', {
      lessonId,
      ...lessonCallerFields()
    })
    printResult(result, json, ({ lesson }) => `Declined shared lesson ${lesson.id}.`)
  },

  'bot lessons edit': async ({ flags, transport, json, cwd }) => {
    const lessonId = requireLessonId(flags)
    const title = getPresentNonBlankStringFlag(flags, 'title')
    const whenToUse = getPresentNonBlankStringFlag(flags, 'when')
    const body = await readLessonBodyFlag(flags, cwd, false)
    const hasForBot = flags.has('for-bot')
    const forBots = getPresentNonBlankRepeatedStringFlag(flags, 'for-bot')
    if (title === undefined && whenToUse === undefined && body === undefined && !hasForBot) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass at least one of --title, --when, --body/--body-file, or --for-bot'
      )
    }
    await assertBotLessonsSupported(transport)

    const roster = hasForBot ? await transport.listRoster() : []
    const targetBotIds = hasForBot ? resolveBotSelectors(roster, forBots) : undefined
    const result = await transport.call('bots.lessons.update', {
      lessonId,
      ...(title ? { title } : {}),
      ...(whenToUse ? { whenToUse } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(targetBotIds ? { targetBotIds } : {}),
      ...lessonCallerFields()
    })
    printResult(result, json, ({ lesson }) => `Updated shared lesson ${lesson.id}.`)
  },

  'bot lessons withdraw': async ({ flags, transport, json }) => {
    const lessonId = requireLessonId(flags)
    await assertBotLessonsSupported(transport)
    const result = await transport.call('bots.lessons.withdraw', {
      lessonId,
      ...lessonCallerFields()
    })
    printResult(
      result,
      json,
      ({ lesson }) => `Withdrew shared lesson ${lesson.id}. It is no longer visible to any bot.`
    )
  }
}

export const BOT_LESSONS_HANDLERS: Record<string, CommandHandler> = Object.fromEntries(
  Object.entries(BOT_LESSONS_RUNNERS).map(([key, run]) => [
    key,
    (ctx: HandlerContext) =>
      run({
        flags: ctx.flags,
        cwd: ctx.cwd,
        json: ctx.json,
        transport: transportFromClient(ctx.client)
      })
  ])
)
