import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_HANDLERS } from './automations'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'

const stdin = vi.hoisted(() => ({ text: '' }))
vi.mock('../arguments/flag-or-stdin-payload', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readStdin: async () => stdin.text
}))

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

  describe('--prompt-file on create', () => {
    const createWith = async (prompt: [string, string], cwd = '/unused') => {
      const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
      const call = vi.spyOn(client, 'call').mockResolvedValue({
        id: 'request',
        ok: true,
        result: {},
        _meta: { runtimeId: 'host' }
      })
      vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      const flags = new Map([
        ['name', 'Daily review'],
        ['trigger', 'daily'],
        ['provider', 'codex'],
        prompt
      ])
      await AUTOMATION_HANDLERS['automations create']({ flags, client, cwd, json: true })
      return call.mock.calls.find(([method]) => method === 'automation.create')?.[1]
    }

    it('reads a multiline prompt from a file relative to cwd', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-automation-prompt-'))
      try {
        await writeFile(join(dir, 'prompt.md'), '\uFEFF# Review\n\n- open PRs\n')
        expect(await createWith(['prompt-file', 'prompt.md'], dir)).toMatchObject({
          prompt: '# Review\n\n- open PRs\n'
        })
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

    it('reads the prompt from stdin with -', async () => {
      stdin.text = 'Triage new issues\nthen summarize\n'
      expect(await createWith(['prompt-file', '-'])).toMatchObject({
        prompt: 'Triage new issues\nthen summarize\n'
      })
    })

    it('refuses an empty prompt file, a missing file, and --prompt with --prompt-file', async () => {
      stdin.text = ' \n\t'
      await expect(createWith(['prompt-file', '-'])).rejects.toMatchObject({
        code: 'invalid_argument',
        message: '--prompt-file requires non-whitespace text'
      })
      await expect(
        createWith(['prompt-file', join(tmpdir(), 'orca-missing-prompt.md')])
      ).rejects.toMatchObject({ code: 'invalid_argument' })

      const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
      const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
      const flags = new Map([
        ['name', 'Daily review'],
        ['trigger', 'daily'],
        ['provider', 'codex'],
        ['prompt', 'inline'],
        ['prompt-file', '-']
      ])
      await expect(
        AUTOMATION_HANDLERS['automations create']({ flags, client, cwd: '/unused', json: true })
      ).rejects.toMatchObject({ message: 'Use either --prompt or --prompt-file, not both' })
      flags.delete('prompt')
      flags.delete('prompt-file')
      await expect(
        AUTOMATION_HANDLERS['automations create']({ flags, client, cwd: '/unused', json: true })
      ).rejects.toMatchObject({ message: 'Missing --prompt or --prompt-file' })
      expect(call).not.toHaveBeenCalled()
    })

    it('refuses a missing prompt file for a bot item before any runtime call', async () => {
      const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
      const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
      const flags = new Map([
        ['name', 'Daily review'],
        ['trigger', 'daily'],
        ['bot', 'ranger'],
        ['item', '1'],
        ['prompt-file', join(tmpdir(), 'orca-missing-prompt.md')]
      ])
      await expect(
        AUTOMATION_HANDLERS['automations create']({ flags, client, cwd: '/unused', json: true })
      ).rejects.toMatchObject({ code: 'invalid_argument' })
      expect(call).not.toHaveBeenCalled()
    })
  })

  it('rejects a whitespace-only --prompt on edit', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
    const flags = new Map([
      ['id', 'automation'],
      ['prompt', ' \t\n']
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
