import { describe, expect, it } from 'vitest'
import { COMMAND_SPECS } from '../specs'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from './args'
import { getRepeatedStringFlag } from './flags'
import { unknownCommandData } from '../discovery/command-suggestion'
import { RuntimeClientError } from '../runtime/connection/types'

describe('parseArgs', () => {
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

type SuggestionData = { suggestions: string[] }

function isSuggestionData(data: unknown): data is SuggestionData {
  if (typeof data !== 'object' || data === null || !('suggestions' in data)) {
    return false
  }
  const suggestions = data.suggestions
  return (
    Array.isArray(suggestions) && suggestions.every((suggestion) => typeof suggestion === 'string')
  )
}

function rejectionSuggestions(argv: string[]): string[] {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(
      argv,
      COMMAND_SPECS.map((spec) => spec.path),
      COMMAND_SPECS
    )
  )
  try {
    validateCommandAndFlags(COMMAND_SPECS, parsed)
  } catch (error) {
    if (error instanceof RuntimeClientError && isSuggestionData(error.data)) {
      return error.data.suggestions
    }
    throw error
  }
  throw new Error(`Expected validation to reject: ${argv.join(' ')}`)
}

describe('command and flag suggestions', () => {
  it.each([
    [['orchestration', 'status'], 'orchestration run-show --id <run_id>'],
    [['orchestration', 'status'], 'orchestration worker-list --run <run_id>'],
    [['orchestration', 'run-status'], 'orchestration run-show --id <run_id>'],
    [['orchestration', 'run-status'], 'orchestration worker-list --run <run_id>'],
    [
      ['orchestration', 'start'],
      'orchestration worker-start --spec <text> --worktree current --agent <agent>'
    ],
    [['terminal', 'kill'], 'terminal close --terminal <handle>'],
    [['worktree', 'rm', '/tmp/old'], 'worktree rm --worktree <selector>'],
    [['worktree', 'remove', '/tmp/old'], 'worktree rm --worktree <selector>'],
    [['worktree', 'delete', '/tmp/old'], 'worktree rm --worktree <selector>'],
    [['repo', 'show', 'acme'], 'repo show --repo <selector>']
  ])('suggests %s -> %s', (argv, expected) => {
    expect(rejectionSuggestions(argv)).toContain(expected)
  })

  it('does not trigger extra-positional suggestions for valid commands', () => {
    expect(unknownCommandData(COMMAND_SPECS, ['worktree', 'rm']).suggestions).not.toContain(
      'worktree rm --worktree <selector>'
    )
    expect(unknownCommandData(COMMAND_SPECS, ['worktree', 'remove']).suggestions).not.toContain(
      'worktree rm --worktree <selector>'
    )
    expect(unknownCommandData(COMMAND_SPECS, ['repo', 'show']).suggestions).not.toContain(
      'repo show --repo <selector>'
    )
    for (const argv of [
      ['worktree', 'rm', '--worktree', 'active'],
      ['worktree', 'remove', '--worktree', 'active'],
      ['repo', 'show', '--repo', 'acme']
    ]) {
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(
          argv,
          COMMAND_SPECS.map((spec) => spec.path),
          COMMAND_SPECS
        )
      )
      expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
    }
  })

  it.each([
    [['terminal', 'read', '--lines', '50'], 'limit'],
    [['orchestration', 'inbox', '--lines', '10'], 'limit'],
    [['agent', 'read', '--lines', '5'], 'limit'],
    [['automations', 'runs', '--lines', '5'], 'limit'],
    [['orchestration', 'worker-start', '--spec', 'x', '--title', 'T'], 'task-title'],
    [['orchestration', 'task-create', '--spec', 'x', '--title', 'T'], 'task-title']
  ])('ranks the accepted flag synonym first in %j', (argv, expected) => {
    expect(rejectionSuggestions(argv)[0]).toBe(expected)
  })

  it('ignores a flag synonym the command does not accept', () => {
    expect(rejectionSuggestions(['terminal', 'read', '--title', 'T'])).not.toContain('task-title')
  })

  it.each([
    [['orchestration', 'run-show', '--run', 'run_1'], ['id']],
    [['orchestration', 'run-use', '--run', 'run_1'], ['id']],
    [['orchestration', 'worker-show', '--task', 'task_1'], ['dispatch']],
    [['orchestration', 'worker-show', '--run', 'run_1'], ['dispatch']],
    [['orchestration', 'worker-read', '--task', 'task_1'], ['dispatch']],
    [['orchestration', 'worker-read', '--run', 'run_1'], ['dispatch']],
    [['automations', 'runs', '--automation', 'auto_1'], ['id']],
    [['automations', 'show', '--automation', 'auto_1'], ['id']],
    [['automations', 'run', '--automation', 'auto_1'], ['id']]
  ])('suggests the command flag alternative in %j', (argv, expected) => {
    expect(rejectionSuggestions(argv)).toEqual(expected)
  })
})
