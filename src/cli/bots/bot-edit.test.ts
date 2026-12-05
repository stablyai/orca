import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BOT_EDIT_HANDLERS } from './bot-edit'

const RUNTIME_ID = 'runtime-1'

function bot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Ranger',
    hostId: 'local',
    folder: 'ranger',
    folderWorkspaceId: 'folder-1',
    agent: 'opencode',
    avatar: null,
    paused: false,
    members: [],
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    slack: null,
    linear: null,
    github: null,
    skillProjects: ['repo-1'],
    ...overrides
  } as Bot
}

function fakeClient(current: Bot) {
  const calls: { method: string; params: unknown }[] = []
  return {
    calls,
    client: {
      call: async (method: string, params?: unknown) => {
        calls.push({ method, params })
        if (method === 'bots.list') {
          return {
            id: 'list',
            ok: true,
            result: { bots: [current], threadReplies: false },
            _meta: { runtimeId: RUNTIME_ID }
          }
        }
        if (method === 'bots.update') {
          const updates = (params as { updates: Partial<Bot> }).updates
          return {
            id: 'update',
            ok: true,
            result: { bot: { ...current, ...updates } },
            _meta: { runtimeId: RUNTIME_ID }
          }
        }
        throw new Error(`unexpected ${method}`)
      }
    } as never
  }
}

async function run(flags: [string, string | boolean][], current = bot()) {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const { client, calls } = fakeClient(current)
  const error = await BOT_EDIT_HANDLERS['bot edit']({
    flags: new Map(flags),
    client,
    cwd: '/',
    json: true,
    rawArgs: []
  }).then(
    () => null,
    (failure: unknown) => failure
  )
  vi.restoreAllMocks()
  return { error, calls }
}

function update(calls: { method: string; params: unknown }[]) {
  return calls.find((call) => call.method === 'bots.update')?.params as
    | { botId: string; updates: Record<string, unknown> }
    | undefined
}

describe('orca bot edit', () => {
  it('sets the model and effort launch', async () => {
    const { error, calls } = await run([
      ['bot', 'Ranger'],
      ['model', 'deepseek-v4.1-flash'],
      ['effort', 'high']
    ])
    expect(error).toBeNull()
    expect(update(calls)).toEqual({
      botId: 'bot-1',
      updates: { launch: { model: 'deepseek-v4.1-flash', options: { effort: 'high' } } }
    })
  })

  it('refuses effort without a model', async () => {
    const { error, calls } = await run([
      ['bot', 'Ranger'],
      ['effort', 'high']
    ])
    expect(error).toMatchObject({ code: 'invalid_argument' })
    expect(update(calls)).toBeUndefined()
  })

  it('pauses and resumes', async () => {
    expect(
      (
        await run([
          ['bot', 'Ranger'],
          ['pause', true]
        ])
      ).calls
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'bots.update',
          params: { botId: 'bot-1', updates: { paused: true } }
        })
      ])
    )
    expect(
      (
        await run([
          ['bot', 'Ranger'],
          ['resume', true]
        ])
      ).calls
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'bots.update',
          params: { botId: 'bot-1', updates: { paused: false } }
        })
      ])
    )
  })

  it('updates look-around and tidy-up partially', async () => {
    const { error, calls } = await run([
      ['bot', 'Ranger'],
      ['look-around', 'off'],
      ['look-around-every', 'twice-daily'],
      ['tidy-up-every', 'week']
    ])
    expect(error).toBeNull()
    expect(update(calls)?.updates).toEqual({
      lookAround: { on: false, every: 'twice-daily' },
      tidyUp: { every: 'week' }
    })
  })

  it('turns notifications on and off', async () => {
    const { error, calls } = await run([
      ['bot', 'Ranger'],
      ['no-notify', 'task-complete'],
      ['notify', 'could-not-finish']
    ])
    expect(error).toBeNull()
    expect(update(calls)?.updates).toEqual({
      notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true }
    })
  })

  it('replaces or clears skill projects', async () => {
    expect(
      (
        await run([
          ['bot', 'Ranger'],
          ['skill-project', 'repo-2']
        ])
      ).calls.find((call) => call.method === 'bots.update')?.params
    ).toEqual({ botId: 'bot-1', updates: { skillProjects: ['repo-2'] } })
    expect(
      (
        await run([
          ['bot', 'Ranger'],
          ['clear-skill-projects', true]
        ])
      ).calls.find((call) => call.method === 'bots.update')?.params
    ).toEqual({ botId: 'bot-1', updates: { skillProjects: [] } })
  })

  it('maps permission-mode default to null', async () => {
    const { error, calls } = await run([
      ['bot', 'Ranger'],
      ['permission-mode', 'default']
    ])
    expect(error).toBeNull()
    expect(update(calls)?.updates).toEqual({ permissionMode: null })
  })

  it('refuses an edit with no fields', async () => {
    const { error, calls } = await run([['bot', 'Ranger']])
    expect(error).toMatchObject({ code: 'invalid_argument' })
    expect(update(calls)).toBeUndefined()
  })
})
