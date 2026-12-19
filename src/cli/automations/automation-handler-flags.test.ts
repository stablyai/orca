import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_HANDLERS } from './automations'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('automations edit schedule flags', () => {
  it('rejects --trigger none with --schedule before any runtime call, and none alone clears the schedule', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
    const flags = new Map([
      ['id', 'automation'],
      ['trigger', 'none'],
      ['schedule', 'weekly']
    ])
    const edit = () =>
      AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })

    await expect(edit()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Use either --trigger or --schedule, not both.'
    })
    expect(call).not.toHaveBeenCalled()

    flags.delete('schedule')
    const automation = { id: 'automation', workspaceMode: 'new_per_run' }
    call.mockResolvedValue({
      id: 'request',
      ok: true,
      result: { automation, owner: null },
      _meta: { runtimeId: 'host' }
    })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    await edit()
    expect(call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({ updates: expect.objectContaining(EVENT_ONLY_SCHEDULE) })
    )
  })
})

describe('automations edit --trigger', () => {
  it('sends a lowercase RRULE in uppercase so an older host parses it', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'request',
      ok: true,
      result: { automation: { id: 'automation', workspaceMode: 'new_per_run' }, owner: null },
      _meta: { runtimeId: 'host' }
    })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const flags = new Map([
      ['id', 'automation'],
      ['trigger', 'freq=weekly;byday=mo,fr;byhour=9;byminute=0']
    ])

    await AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })

    expect(call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({
        updates: expect.objectContaining({ rrule: 'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=0' })
      })
    )
  })
})

describe('automations --prompt', () => {
  it('rejects a whitespace-only --prompt on create and passes valid text through unchanged', async () => {
    const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
    const flags = new Map([
      ['name', 'Daily review'],
      ['trigger', 'daily'],
      ['provider', 'codex'],
      ['prompt', ' \t\n']
    ])
    const create = () =>
      AUTOMATION_HANDLERS['automations create']({
        flags,
        client,
        cwd: '/unused',
        json: true
      })

    await expect(create()).rejects.toMatchObject({ code: 'invalid_argument' })

    flags.set('prompt', '  변경 사항 요약\n    다음 단계\n')
    call.mockResolvedValue({ id: 'request', ok: true, result: {}, _meta: { runtimeId: 'host' } })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    await create()
    expect(call).toHaveBeenCalledWith(
      'automation.create',
      expect.objectContaining({ prompt: '  변경 사항 요약\n    다음 단계\n' })
    )
  })

  it.each(['', ' \t\n'])('rejects a blank --prompt %j on edit', async (prompt) => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
    const flags = new Map([
      ['id', 'automation'],
      ['prompt', prompt]
    ])

    await expect(
      AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  })
})

describe('automations create --base-branch', () => {
  it.each([
    { value: '   ', expected: undefined },
    { value: ' main ', expected: 'main' }
  ])('sends $expected for --base-branch "$value"', async ({ value, expected }) => {
    const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
    const call = vi
      .spyOn(client, 'call')
      .mockResolvedValue({ id: 'request', ok: true, result: {}, _meta: { runtimeId: 'host' } })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const flags = new Map([
      ['name', 'Daily review'],
      ['trigger', 'daily'],
      ['provider', 'codex'],
      ['prompt', 'Review changes'],
      ['base-branch', value]
    ])

    await AUTOMATION_HANDLERS['automations create']({ flags, client, cwd: '/unused', json: true })

    const createCall = call.mock.calls.find(([method]) => method === 'automation.create')
    expect(createCall?.[1]).toHaveProperty('baseBranch', expected)
  })
})

describe('automations edit --bot', () => {
  const botAutomation = {
    id: 'automation',
    workspaceMode: 'existing',
    bot: { botId: 'nora', runsIn: 'new', resultsTo: 'chat' }
  }

  /** The updates a save carries, so the mock answers `automation.update` with what it saved. */
  function automationUpdates(params: unknown): Record<string, unknown> {
    if (typeof params !== 'object' || params === null || !('updates' in params)) {
      return {}
    }
    const { updates } = params
    return typeof updates === 'object' && updates !== null ? { ...updates } : {}
  }

  function mockEdit(
    automation: Record<string, unknown>,
    extra: [string, string][] = [],
    bot: { id: string; name: string } = { id: 'ranger', name: 'Ranger' }
  ) {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi
      .spyOn(client, 'call')
      .mockImplementation(async (method: string, params?: unknown) => {
        const result =
          method === 'bots.list'
            ? { bots: [{ ...bot, agent: 'claude' }] }
            : { automation: { ...automation, ...automationUpdates(params) }, owner: null }
        return { id: 'request', ok: true, result, _meta: { runtimeId: 'host' } }
      })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const flags = new Map([['id', 'automation'], ['bot', bot.name], ...extra])
    return {
      call,
      run: () =>
        AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })
    }
  }

  it('saves the bot --bot names and leaves its schedule and results as they were', async () => {
    const rrule = 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'
    const dtstart = Date.UTC(2026, 0, 1, 9)
    const { run } = mockEdit({ ...botAutomation, rrule, dtstart })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await run()

    const saved = JSON.parse(String(log.mock.calls.at(-1)?.[0])).result.automation
    expect(saved.bot).toEqual({ botId: 'ranger', runsIn: 'new', resultsTo: 'chat' })
    expect(saved.rrule).toBe(rrule)
    expect(saved.dtstart).toBe(dtstart)
  })

  const withChat = {
    ...botAutomation,
    bot: { ...botAutomation.bot, runsIn: 'chat', chat: { sessionId: 'nora-chat' } }
  }

  it('refuses to move a chat saved for the old bot unless --runs-in names one', async () => {
    const { run } = mockEdit(withChat)

    await expect(run()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('continues a chat saved for the old bot')
    })

    const named = mockEdit(withChat, [['runs-in', 'chat:ranger-chat']])
    await named.run()

    expect(named.call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({
        updates: expect.objectContaining({
          bot: {
            botId: 'ranger',
            runsIn: 'chat',
            resultsTo: 'chat',
            chat: { sessionId: 'ranger-chat' }
          }
        })
      })
    )
  })

  it('rejects an empty --bot and leaves a move to the saved bot alone', async () => {
    const empty = mockEdit(botAutomation, [['bot', '']])
    await expect(empty.run()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing value for --bot'
    })

    const same = mockEdit(
      { ...botAutomation, once: { by: 1 }, on: [{ id: 'hook', source: 'webhook', event: 'call' }] },
      [],
      { id: 'nora', name: 'Nora' }
    )
    await same.run()
    expect(same.call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({ updates: expect.not.objectContaining({ bot: expect.anything() }) })
    )
  })

  it('refuses to move a webhook rule or a wait, unless the same edit drops the rule', async () => {
    const webhook = mockEdit({
      ...botAutomation,
      on: [{ id: 'hook', source: 'webhook', event: 'call' }]
    })
    await expect(webhook.run()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('webhook belongs to its bot')
    })

    const dropped = mockEdit(
      { ...botAutomation, on: [{ id: 'hook', source: 'webhook', event: 'call' }] },
      [['on', 'none']]
    )
    await dropped.run()
    expect(dropped.call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({ updates: expect.objectContaining({ on: [] }) })
    )

    const wait = mockEdit({ ...botAutomation, once: { by: 1 } })
    await expect(wait.run()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining("can't move a wait")
    })
  })

  it('refuses to move a project automation', async () => {
    const { run } = mockEdit({ id: 'automation', workspaceMode: 'new_per_run' })

    await expect(run()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: "--bot moves a bot's automation to another bot; this automation belongs to a project"
    })
  })
})

describe('automations runs', () => {
  it.each([
    ['id', 'Missing value for --id'],
    ['cursor', 'Missing value for --cursor'],
    ['limit', 'Missing value for --limit.']
  ])('rejects an empty --%s before reading any runs', async (option, message) => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))

    await expect(
      AUTOMATION_HANDLERS['automations runs']({
        flags: new Map([[option, '']]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument', message })
    expect(call).not.toHaveBeenCalled()
  })
})
