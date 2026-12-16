import { describe, expect, it } from 'vitest'

import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { COMMAND_SPECS } from '../specs'
import {
  normalizeCommandPositionals,
  parseArgs,
  resolveHelpPath,
  validateCommandAndFlags
} from './args'
import { getRepeatedStringFlag } from './flags'

describe('parseArgs', () => {
  it.each([
    [['--focus', 'failing checks on my PRs'], 'failing checks on my PRs'],
    [['--focus', ''], ''],
    [['--focus=failing checks'], 'failing checks'],
    [['--focus', 'x', '--json'], 'x']
  ])('reads look-around set %j as focus text', (focusArgs, focus) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(['bot', 'look-around', 'set', ...focusArgs], paths, COMMAND_SPECS)

    expect(parsed.commandPath).toEqual(['bot', 'look-around', 'set'])
    expect(parsed.flags.get('focus')).toBe(focus)
    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
  })

  it.each([
    [['linear', 'issue', '--activity', 'ENG-123'], 'activity', 'id', 'ENG-123'],
    [['google', 'bot', '--on', 'Scout'], 'on', 'bot', 'Scout'],
    [['plugin', 'shot', '--window', 'acme.todos'], 'window', 'plugin', 'acme.todos'],
    [['automations', 'edit', '--once', '2f9e1c'], 'once', 'id', '2f9e1c'],
    [['automations', 'edit', '--disabled', '2f9e1c'], 'disabled', 'id', '2f9e1c'],
    [['agent', 'send', '--now', 'orca_session_id:abc', 'Run again'], 'now', 'text', 'Run again']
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
    [['mcp', 'exec', '--agent', 'codex', '--outside-workspace=true'], 'outside-workspace'],
    [
      [
        'orchestration',
        'approve',
        '--dispatch',
        'ctx_1',
        '--prompt',
        'item_1',
        '--reason',
        'ok',
        '--for-session=false'
      ],
      'for-session'
    ]
  ])('refuses a value for the switch in %j', (argv, flag) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(argv, paths, COMMAND_SPECS)

    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).toThrow(
      `--${flag} does not take a value.`
    )
  })

  it('accepts bare --for-session on orchestration approve', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(
      [
        'orchestration',
        'approve',
        '--dispatch',
        'ctx_1',
        '--prompt',
        'item_1',
        '--reason',
        'ok',
        '--for-session'
      ],
      paths,
      COMMAND_SPECS
    )

    expect(parsed.flags.get('for-session')).toBe(true)
    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
  })

  it('refuses a value for every switch a usage line shows bare', () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    for (const spec of COMMAND_SPECS) {
      for (const flag of spec.allowedFlags) {
        const shown = new RegExp(`--${flag}(?![\\w-])`).test(spec.usage)
        const shownWithValue = new RegExp(`--${flag}(=|\\s+\\[?[<\\w"'])`).test(spec.usage)
        if (CLI_GLOBAL_FLAGS.includes(flag) || !shown || shownWithValue) {
          continue
        }
        const parsed = parseArgs([...spec.path, `--${flag}=x`], paths, COMMAND_SPECS)
        expect
          .soft(
            () => validateCommandAndFlags(COMMAND_SPECS, parsed),
            `${spec.path.join(' ')} --${flag}`
          )
          .toThrow(`--${flag} does not take a value.`)
      }
    }
  })

  it.each([
    [['tab', 'move', '--tab', 't1', '--new-window']],
    [['tab', 'move', '--tab=t1', '--back']],
    [['tab', 'move', '--back', '--tab', 't1']]
  ])('reads the tab id after --tab in %j', (argv) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))

    expect(parsed.commandPath).toEqual(['tab', 'move'])
    expect(parsed.flags.get('tab')).toBe('t1')
    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
  })

  it.each([
    [['status', '--json'], true],
    [['status', '--json=true'], true],
    [['status', '--json=false'], false],
    [['status', '--json', '--json=false'], false],
    [['status', '--json=false', '--json'], true]
  ])('reads the global json switch in %j', (argv, on) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = parseArgs(argv, paths, COMMAND_SPECS)

    expect(parsed.flags.has('json')).toBe(on)
    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
  })

  it.each([
    [['status', '--help=true'], ['status']],
    [['status', '--help=false'], null]
  ])('reads the global help switch in %j', (argv, helpPath) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)

    expect(resolveHelpPath(parseArgs(argv, paths, COMMAND_SPECS))).toEqual(helpPath)
  })

  it.each([
    [['status', '--json='], 'json'],
    [['status', '--json=1'], 'json'],
    [['status', '--help=yes'], 'help']
  ])('keeps any other value of a global switch on in %j', (argv, flag) => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)

    expect(parseArgs(argv, paths, COMMAND_SPECS).flags.get(flag)).toBe(true)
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

  it('preserves a selector value that is also a registered command', () => {
    const parsed = parseArgs(
      ['--environment', 'status', 'worktree', 'list'],
      [['status'], ['worktree', 'list']]
    )

    expect(parsed.commandPath).toEqual(['worktree', 'list'])
    expect(parsed.flags.get('environment')).toBe('status')
  })

  it('preserves a selector value that is also a command group', () => {
    const parsed = parseArgs(
      ['--environment', 'worktree', 'status'],
      [['status'], ['worktree', 'list']]
    )

    expect(parsed.commandPath).toEqual(['status'])
    expect(parsed.flags.get('environment')).toBe('worktree')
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
