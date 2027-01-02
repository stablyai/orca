import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotRosterEntry } from '#shared/bot-roster'
import { BOTS_LESSONS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotSharedLesson } from '#shared/bots/lessons/bot-shared-lesson'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_LESSONS_COMMAND_SPECS } from '../specs/bot-lessons'
import {
  BOT_LESSONS_RUNNERS,
  type BotLessonsRunContext,
  type BotLessonsTransport
} from './bot-lessons'

function sampleLesson(overrides: Partial<BotSharedLesson> = {}): BotSharedLesson {
  return {
    id: 'les_001',
    title: 'Check portrait hands',
    whenToUse: 'Generating images of people',
    body: 'Keep hands relaxed and count fingers explicitly.',
    status: 'pending',
    targetBotIds: ['bot-b'],
    provenance: {
      sourceBotId: 'bot-a',
      sourceBotName: 'Alpha',
      learnedAt: '2026-04-01T10:00:00.000Z',
      sourceTask: 'Banner refresh',
      sourceItemId: '19'
    },
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides
  }
}

type RpcCallRecord = { method: string; params: unknown }

function okReply<T>(result: T): RuntimeRpcSuccess<T> {
  return { id: 'req-1', ok: true, result, _meta: { runtimeId: 'rt-local' } }
}

function createMockRun(
  argv: string[],
  options: {
    capabilities?: readonly string[]
    cwd?: string
    listedLessons?: BotSharedLesson[]
    returnedLesson?: BotSharedLesson
  } = {}
) {
  const calls: RpcCallRecord[] = []
  const capabilities = options.capabilities ?? [BOTS_LESSONS_RUNTIME_CAPABILITY]
  const parsed = normalizeCommandPositionals(
    BOT_LESSONS_COMMAND_SPECS,
    parseArgs(
      argv,
      BOT_LESSONS_COMMAND_SPECS.map((spec) => spec.path),
      BOT_LESSONS_COMMAND_SPECS
    )
  )
  const key = parsed.commandPath.join(' ')
  const roster: BotRosterEntry[] = [
    { id: 'bot-a', name: 'Alpha', agent: 'claude', paused: false, specialty: null, linked: [] },
    { id: 'bot-b', name: 'Beta', agent: 'claude', paused: false, specialty: null, linked: [] }
  ]
  const returnedLesson = options.returnedLesson ?? sampleLesson()
  const listedLessons = options.listedLessons ?? [returnedLesson]
  type TestLessonMethod =
    | 'bots.lessons.propose'
    | 'bots.lessons.list'
    | 'bots.lessons.get'
    | 'bots.lessons.approve'
    | 'bots.lessons.decline'
    | 'bots.lessons.update'
    | 'bots.lessons.withdraw'
  const replies: Pick<RpcResultByMethod, TestLessonMethod> = {
    'bots.lessons.propose': { lesson: returnedLesson },
    'bots.lessons.list': { lessons: listedLessons },
    'bots.lessons.get': { lesson: returnedLesson },
    'bots.lessons.approve': { lesson: returnedLesson },
    'bots.lessons.decline': { lesson: returnedLesson },
    'bots.lessons.update': { lesson: returnedLesson },
    'bots.lessons.withdraw': { lesson: returnedLesson }
  }
  const transport: BotLessonsTransport = {
    getCapabilities: async () => capabilities,
    listRoster: async () => roster,
    call: async <M extends TestLessonMethod>(
      method: M,
      params: unknown
    ): Promise<RuntimeRpcSuccess<Pick<RpcResultByMethod, TestLessonMethod>[M]>> => {
      calls.push({ method, params })
      return okReply(replies[method])
    }
  }
  const context: BotLessonsRunContext = {
    flags: parsed.flags,
    transport,
    json: parsed.flags.has('json'),
    cwd: options.cwd ?? process.cwd()
  }
  return { key, context, calls }
}

describe('orca bot lessons CLI handlers', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('proposes a lesson from --body-file and resolves --for-bot names to bot IDs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-cli-lessons-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const bodyPath = join(dir, 'lesson.md')
    await writeFile(bodyPath, 'Generalized advice from file.\n', 'utf8')

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { key, context, calls } = createMockRun(
      [
        'bot',
        'lessons',
        'propose',
        '--title',
        'Check portrait hands',
        '--when',
        'Generating images of people',
        '--body-file',
        bodyPath,
        '--for-bot',
        'Beta',
        '--task',
        'Banner refresh',
        '--item',
        '19',
        '--json'
      ],
      { cwd: dir }
    )

    await BOT_LESSONS_RUNNERS[key]!(context)

    const proposeCall = calls.find((call) => call.method === 'bots.lessons.propose')
    expect(proposeCall?.params).toMatchObject({
      title: 'Check portrait hands',
      whenToUse: 'Generating images of people',
      body: 'Generalized advice from file.\n',
      targetBotIds: ['bot-b'],
      sourceTask: 'Banner refresh',
      sourceItemId: '19'
    })
    expect(logSpy).toHaveBeenCalled()
  })

  it('rejects blank flags, conflicting body flags, invalid status, missing approval targets, and empty edits', async () => {
    const cases: string[][] = [
      ['bot', 'lessons', 'propose', '--title', '   ', '--when', 'W', '--body', 'B'],
      ['bot', 'lessons', 'propose', '--title', 'T', '--when', '   ', '--body', 'B'],
      ['bot', 'lessons', 'propose', '--title', 'T', '--when', 'W', '--body', '   '],
      [
        'bot',
        'lessons',
        'propose',
        '--title',
        'T',
        '--when',
        'W',
        '--body',
        'B',
        '--body-file',
        'a.md'
      ],
      [
        'bot',
        'lessons',
        'propose',
        '--title',
        'T',
        '--when',
        'W',
        '--body',
        'B',
        '--for-bot',
        '  '
      ],
      ['bot', 'lessons', 'list', '--status', 'bogus'],
      ['bot', 'lessons', 'approve', 'les_001'],
      ['bot', 'lessons', 'edit', 'les_001']
    ]

    for (const argv of cases) {
      const { key, context } = createMockRun(argv)
      await expect(BOT_LESSONS_RUNNERS[key]!(context)).rejects.toThrowError(RuntimeClientError)
    }
  })

  it('fails with incompatible_runtime when host lacks bots.lessons.v1 capability', async () => {
    const { key, context } = createMockRun(['bot', 'lessons', 'list'], { capabilities: [] })
    await expect(BOT_LESSONS_RUNNERS[key]!(context)).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
  })

  it('dispatches list, get, approve, decline, edit, and withdraw with resolved targets', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const approveRig = createMockRun([
      'bot',
      'lessons',
      'approve',
      'les_001',
      '--for-bot',
      'Alpha',
      '--for-bot',
      'Beta',
      '--title',
      'Edited title',
      '--json'
    ])
    await BOT_LESSONS_RUNNERS[approveRig.key]!(approveRig.context)
    expect(approveRig.calls.find((c) => c.method === 'bots.lessons.approve')?.params).toMatchObject(
      {
        lessonId: 'les_001',
        targetBotIds: ['bot-a', 'bot-b'],
        title: 'Edited title'
      }
    )

    const listRig = createMockRun(
      ['bot', 'lessons', 'list', '--status', 'approved', '--bot', 'Beta'],
      { listedLessons: [sampleLesson({ status: 'approved' })] }
    )
    await BOT_LESSONS_RUNNERS[listRig.key]!(listRig.context)
    expect(listRig.calls.find((c) => c.method === 'bots.lessons.list')?.params).toMatchObject({
      status: 'approved',
      targetBotId: 'bot-b'
    })

    const getRig = createMockRun(['bot', 'lessons', 'get', 'les_001'])
    await BOT_LESSONS_RUNNERS[getRig.key]!(getRig.context)
    expect(getRig.calls.find((c) => c.method === 'bots.lessons.get')?.params).toMatchObject({
      lessonId: 'les_001'
    })

    const declineRig = createMockRun(['bot', 'lessons', 'decline', 'les_001'])
    await BOT_LESSONS_RUNNERS[declineRig.key]!(declineRig.context)
    expect(declineRig.calls.find((c) => c.method === 'bots.lessons.decline')?.params).toMatchObject(
      {
        lessonId: 'les_001'
      }
    )

    const editRig = createMockRun([
      'bot',
      'lessons',
      'edit',
      'les_001',
      '--when',
      'Updated trigger',
      '--for-bot',
      'Alpha'
    ])
    await BOT_LESSONS_RUNNERS[editRig.key]!(editRig.context)
    expect(editRig.calls.find((c) => c.method === 'bots.lessons.update')?.params).toMatchObject({
      lessonId: 'les_001',
      whenToUse: 'Updated trigger',
      targetBotIds: ['bot-a']
    })

    const withdrawRig = createMockRun(['bot', 'lessons', 'withdraw', 'les_001'])
    await BOT_LESSONS_RUNNERS[withdrawRig.key]!(withdrawRig.context)
    expect(
      withdrawRig.calls.find((c) => c.method === 'bots.lessons.withdraw')?.params
    ).toMatchObject({
      lessonId: 'les_001'
    })
  })
})
