import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { AUTOMATION_HANDLERS } from '../automations/automations'
import { getScheduleFlag } from '../automations/automation-handler-flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { formatCommandHelp } from '../discovery/help'
import { COMMAND_SPECS } from '../specs'
import { buildSaveIssueRequest } from '../linear/linear-save-issue-request'
import {
  findCommandSpec,
  normalizeCommandPositionals,
  parseArgs,
  resolveHelpPath,
  validateCommandAndFlags
} from './args'
import { getRepeatedStringFlag } from './flags'

describe('parseArgs', () => {
  it('warns about terminal conversation loss before removing an OpenCode account', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(['account', 'rm', '--help'], paths, COMMAND_SPECS)
    const spec = findCommandSpec(COMMAND_SPECS, resolveHelpPath(parsed) ?? [])
    expect(spec && formatCommandHelp(spec)).toMatch(
      /conversations from OpenCode terminals .*deleted/i
    )
  })

  it('keeps a missing automation schedule visible when the option is repeated', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const read = (command: 'create' | 'edit', ...args: string[]) => {
      const argv = ['automations', command, ...args]
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(argv, paths, COMMAND_SPECS)
      )
      validateCommandAndFlags(COMMAND_SPECS, parsed)
      return getScheduleFlag(parsed.flags, { allowEventOnly: command === 'edit' })
    }

    expect(() =>
      read('edit', '2f9e1c', '--trigger', '', '--trigger', 'daily', '--enabled')
    ).toThrow('Missing value for --trigger')
    expect(() => read('create', '--schedule=', '--schedule', 'daily')).toThrow(
      'Missing value for --schedule'
    )
    expect(() => read('create', '--schedule', '--schedule', 'daily')).toThrow(
      'Missing value for --schedule'
    )
    expect(read('edit', '2f9e1c', '--trigger', 'hourly', '--trigger', 'daily')?.rrule).toBe(
      'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'
    )
  })

  it('documents and handles automations edit --prompt-file, --prompt, --enabled, and --disabled', async () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const helpSpec = findCommandSpec(
      COMMAND_SPECS,
      resolveHelpPath(parseArgs(['automations', 'edit', '--help'], paths, COMMAND_SPECS)) ?? []
    )
    const help = helpSpec ? formatCommandHelp(helpSpec) : ''
    const usageLine = help.split('\n').find((line) => line.startsWith('Usage:')) ?? ''
    expect(usageLine).toContain('--prompt <text> | --prompt-file <path|->')
    expect(usageLine).toContain('--enabled | --disabled')
    expect(help).toContain('--prompt-file <path|->')

    const dir = await mkdtemp(join(tmpdir(), 'orca-automations-edit-'))
    const originalStdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const runEdit = async (
      argv: string[],
      calls: { method: string; params: Record<string, unknown> }[] = []
    ) => {
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(['automations', 'edit', ...argv], paths, COMMAND_SPECS)
      )
      validateCommandAndFlags(COMMAND_SPECS, parsed)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automations edit accesses only call and isRemote.
      const client = {
        isRemote: false,
        call: async (method: string, params: Record<string, unknown>) => {
          calls.push({ method, params })
          if (method === 'automation.show') {
            return {
              ok: true,
              result: { automation: { id: '2f9e1c', precheck: null, workspaceMode: 'new_per_run' } }
            }
          }
          return { ok: true, result: { automation: { id: '2f9e1c' } } }
        }
      } as unknown as HandlerContext['client']
      await AUTOMATION_HANDLERS['automations edit']({
        flags: parsed.flags,
        client,
        cwd: dir,
        json: true
      })
      return calls
    }

    try {
      await writeFile(join(dir, 'prompt.md'), 'Step 1\nStep 2 with "quotes"\n')
      await writeFile(join(dir, 'blank.md'), '  \n\t\n')

      const fromFile = await runEdit(['2f9e1c', '--prompt-file', 'prompt.md'])
      expect(fromFile.at(-1)).toMatchObject({
        method: 'automation.update',
        params: { id: '2f9e1c', updates: { prompt: 'Step 1\nStep 2 with "quotes"\n' } }
      })

      Object.defineProperty(process, 'stdin', {
        value: Readable.from([Buffer.from('Piped step 1\nPiped step 2\n')]),
        configurable: true
      })
      const fromStdin = await runEdit(['2f9e1c', '--prompt-file', '-'])
      expect(fromStdin.at(-1)).toMatchObject({
        method: 'automation.update',
        params: { id: '2f9e1c', updates: { prompt: 'Piped step 1\nPiped step 2\n' } }
      })

      const toggled = await runEdit(['2f9e1c', '--disabled'])
      expect(toggled.at(-1)).toMatchObject({
        method: 'automation.update',
        params: { id: '2f9e1c', updates: { enabled: false, prompt: undefined } }
      })

      for (const [argv, message] of [
        [
          ['2f9e1c', '--prompt', 'inline', '--prompt-file', 'prompt.md'],
          'Use either --prompt or --prompt-file, not both'
        ],
        [['2f9e1c', '--prompt', ''], '--prompt requires non-whitespace text'],
        [['2f9e1c', '--prompt-file', 'blank.md'], 'Missing --prompt: blank.md is empty'],
        [['2f9e1c', '--prompt-file', 'missing.md'], 'Could not read']
      ] as const) {
        const calls: { method: string; params: Record<string, unknown> }[] = []
        await expect(runEdit([...argv], calls)).rejects.toMatchObject({
          code: 'invalid_argument',
          message: expect.stringContaining(message)
        })
        expect(calls).toEqual([])
      }
    } finally {
      Object.defineProperty(process, 'stdin', originalStdin)
      logSpy.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('requires a value for repeatable valueFlags overrides such as gmail label --remove', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const validate = (...args: string[]) => {
      const argv = ['gmail', 'label', 'gmail:thread:18c2f0a1b2c3d4e5', ...args]
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(argv, paths, COMMAND_SPECS)
      )
      validateCommandAndFlags(COMMAND_SPECS, parsed)
      return getRepeatedStringFlag(parsed.flags, 'remove')
    }

    expect(() => validate('--remove', '--remove', 'To do')).toThrow(
      'Flag --remove requires a value.'
    )
    expect(() => validate('--remove')).toThrow('Flag --remove requires a value.')
    expect(validate('--remove', 'To do', '--remove', 'Receipts')).toEqual(['To do', 'Receipts'])
  })

  it('resolves help before a help switch can become the title of a new Google Sheet', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parse = (args: string[]) =>
      normalizeCommandPositionals(COMMAND_SPECS, parseArgs(args, paths, COMMAND_SPECS))

    expect(resolveHelpPath(parse(['sheets', 'create', '-h']))).toEqual(['sheets', 'create'])
    expect(resolveHelpPath(parse(['sheets', 'create', '--h']))).toEqual(['sheets', 'create'])
    expect(parse(['sheets', 'create', '--', '-h']).flags.get('title')).toBe('-h')
    expect(parse(['sheets', 'create', '--title=-h']).flags.get('title')).toBe('-h')
  })

  it.each([
    [['linear', 'issue', '--activity', 'ENG-123'], 'activity', 'id', 'ENG-123'],
    [['google', 'bot', '--on', 'Scout'], 'on', 'bot', 'Scout'],
    [['plugin', 'shot', '--window', 'acme.todos'], 'window', 'plugin', 'acme.todos'],
    [['automations', 'edit', '--once', '2f9e1c'], 'once', 'id', '2f9e1c'],
    [['automations', 'edit', '--disabled', '2f9e1c'], 'disabled', 'id', '2f9e1c'],
    [['agent', 'send', '--now', 'orca_session_id:abc', 'Run again'], 'now', 'text', 'Run again'],
    [['emulator', 'attach', '--split', 'iPhone 17'], 'split', 'device', 'iPhone 17']
  ])('keeps the positional that follows a switch in %j', (argv, switchFlag, positional, value) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))

    expect(parsed.flags.get(switchFlag)).toBe(true)
    expect(parsed.flags.get(positional)).toBe(value)
  })

  it.each([
    [['terminal', 'send', '--text', 'hi', '--enter=true'], 'enter'],
    [['cookie', 'set', '--name', 's', '--value', 'v', '--secure=false', '--secure'], 'secure'],
    [['orchestration', 'reset', '--all=false'], 'all'],
    [['bot', 'reply', '--leave-thread=false'], 'leave-thread'],
    [['orchestration', 'send', '--subject', 'hi', '--interrupt=yes'], 'interrupt'],
    [['worktree', 'set', '--worktree', 'active', '--unread=x'], 'unread'],
    [['worktree', 'create', '--name', 'x', '--no-parent=true'], 'no-parent'],
    [['worktree', 'set', '--worktree', 'active', '--no-parent=true'], 'no-parent'],
    [['google', 'disconnect', '--revoke=true'], 'revoke'],
    [['calendar', 'list', '--calendars=true'], 'calendars'],
    [['browser', 'identity', 'set', '--mode', 'clean', '--reset=true'], 'reset'],
    [['bot', 'look-around', 'set', '--weekdays-only=true'], 'weekdays-only'],
    [['bot', 'look-around', 'set', '--on=true'], 'on'],
    [['bot', 'look-around', 'set', '--off=true'], 'off'],
    [['bot', 'look-around', 'set', '--every-day=true'], 'every-day'],
    [['bot', 'item', 'list', '--everyone=false'], 'everyone'],
    [['mcp', 'exec', '--agent', 'codex', '--outside-workspace=true'], 'outside-workspace']
  ])('refuses a value for the switch in %j', (argv, flag) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(argv, paths, COMMAND_SPECS)

    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).toThrow(
      `--${flag} does not take a value.`
    )
  })

  it.each([
    [['tab', 'profile', 'create', '--label', 'A', '--label', 'B'], 'label', ['B']],
    [['account', 'add', '--label', 'A', '--label', 'B'], 'label', ['B']],
    [['linear', 'list-issues', '--label', 'A', '--label', 'B'], 'label', ['B']],
    [['linear', 'create', '--title', 'x', '--label', 'A', '--label', 'B'], 'label', ['A', 'B']],
    [['linear', 'save-issue', '--label', 'A', '--label', 'B'], 'label', ['A', 'B']],
    [['linear', 'label', 'set', 'ENG-1', '--label', 'A', '--label', 'B'], 'label', ['A', 'B']],
    [['skills', 'share', '--skill', 'A', '--skill', 'B'], 'skill', ['A', 'B']],
    [['skills', 'install', '--skill', 'A', '--skill', 'B'], 'skill', ['A', 'B']]
  ])('keeps every repeat only where the command takes a list, in %j', (argv, flag, values) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(argv, paths, COMMAND_SPECS)

    expect(getRepeatedStringFlag(parsed.flags, flag)).toEqual(values)
  })

  it('keeps an explicit Linear label clear distinct from an incomplete replacement', async () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const save = (...args: string[]) => {
      const argv = ['linear', 'save-issue', 'ENG-123', ...args]
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(argv, paths, COMMAND_SPECS)
      )
      return buildSaveIssueRequest(parsed.flags, process.cwd(), false)
    }

    expect((await save('--label', '')).labels).toEqual([])
    await expect(save('--label', 'Bug', '--label', '')).rejects.toThrow('Missing value for --label')
  })

  it('preserves a selector value that is also a registered command', () => {
    const parsed = parseArgs(
      ['--environment', 'status', 'worktree', 'list'],
      [['status'], ['worktree', 'list']]
    )

    expect(parsed.commandPath).toEqual(['worktree', 'list'])
    expect(parsed.flags.get('environment')).toBe('status')
  })

  it('normalizes partial positionals without conflicting later flag-supplied args', () => {
    const parsed = normalizeCommandPositionals(
      [
        {
          path: ['emulator', 'permissions'],
          summary: 'Permissions',
          usage: 'orca emulator permissions <op> <package> [permission]',
          allowedFlags: ['op', 'package', 'permission'],
          positionalArgs: ['op', 'package', 'permission']
        }
      ],
      parseArgs([
        'emulator',
        'permissions',
        'grant',
        '--package',
        'com.example.app',
        '--permission',
        'android.permission.CAMERA'
      ])
    )

    expect(parsed.commandPath).toEqual(['emulator', 'permissions'])
    expect(parsed.flags.get('op')).toBe('grant')
    expect(parsed.flags.get('package')).toBe('com.example.app')
    expect(parsed.flags.get('permission')).toBe('android.permission.CAMERA')
    expect(parsed.positionalFlagConflicts).toEqual([])
  })
})
