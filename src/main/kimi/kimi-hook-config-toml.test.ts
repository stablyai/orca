import { describe, expect, it } from 'vitest'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import {
  applyManagedKimiHooks,
  buildManagedKimiHooksBlock,
  KIMI_HOOK_EVENTS,
  inspectManagedKimiHooks,
  removeManagedKimiHooks,
  type ManagedCommandMatcher
} from './kimi-hook-config-toml'

const COMMAND =
  "if [ -x '/home/u/.topo/agent-hooks/kimi-hook.sh' ]; then /bin/sh '/home/u/.topo/agent-hooks/kimi-hook.sh'; fi"
const isManaged = (command: string | undefined): boolean =>
  typeof command === 'string' && command.includes('agent-hooks/kimi-hook.sh')
const START_MARKER = '# >>> topo-managed-kimi-hooks (managed by Topo; do not edit) >>>'

function install(
  configText: string,
  command = COMMAND,
  isManagedCommand: ManagedCommandMatcher = isManaged
): string {
  const next = applyManagedKimiHooks(configText, command, isManagedCommand)
  if (!next?.installed) {
    throw new Error('install produced TOML Kimi cannot load')
  }
  return next.text
}

/** Drops only the `# <<< ... <<<` line, the hand-edit that orphans the block. */
function deleteEndMarker(text: string): string {
  return text.replace(/\r?\n# <<< topo-managed-kimi-hooks <<<(?=\r?\n|$)/, '')
}

// #18861: an orphaned start marker used to make every following byte "managed".
describe('orphaned managed block ownership (#18861)', () => {
  const USER_TAIL = [
    '[providers."mine"]',
    'type = "openai"',
    'api_key = "sk-secret"',
    '',
    '[[hooks]]',
    'event = "Stop"',
    'command = "node my-own-hook.mjs"'
  ].join('\n')

  function orphanedWithUserTail(): string {
    const installed = install('default_model = "x"\n')
    return `${deleteEndMarker(installed)}\n${USER_TAIL}\n`
  }

  it('keeps user tables appended after an orphaned block through remove', () => {
    const { text, changed } = removeManagedKimiHooks(orphanedWithUserTail(), isManaged)
    expect(changed).toBe(true)
    expect(text).toContain('api_key = "sk-secret"')
    expect(text).toContain('command = "node my-own-hook.mjs"')
    expect(text).toContain('default_model = "x"')
    expect(text).not.toContain(START_MARKER)
    expect(text).not.toContain('agent-hooks/kimi-hook.sh')
  })

  it('reclaims a genuinely managed orphan table but stops at the first user line', () => {
    const orphan = [
      'default_model = "x"',
      '',
      START_MARKER,
      '[[hooks]]',
      `event = "Stop"`,
      `command = "${COMMAND.replaceAll('"', '')}"`,
      'timeout = 10',
      '[hand.written]',
      'value = "keep"',
      ''
    ].join('\n')
    const { text, changed } = removeManagedKimiHooks(orphan, isManaged)
    expect(changed).toBe(true)
    expect(text).toBe('default_model = "x"\n[hand.written]\nvalue = "keep"\n')
  })

  // Extent safety: a multi-line value means the table's end is not knowable by
  // line scanning, so splicing it would take the wrong bytes.
  it('fails closed on a table whose value spans lines', () => {
    const orphan = [
      START_MARKER,
      '[[hooks]]',
      'event = "Stop"',
      `command = "${COMMAND.replaceAll('"', '')}"`,
      'args = [',
      '  "a"',
      ']',
      ''
    ].join('\n')
    const { text } = removeManagedKimiHooks(orphan, isManaged)
    expect(text).toContain('args = [')
    expect(text).not.toContain(START_MARKER)
  })

  // TOML gaps do not end tables; removing a partial run would orphan later keys.
  it('fails closed when more keys follow a gap inside the table', () => {
    for (const gap of ['', '# note']) {
      const orphan = [
        START_MARKER,
        '[[hooks]]',
        'event = "Stop"',
        `command = "${COMMAND.replaceAll('"', '')}"`,
        gap,
        'timeout = 10',
        ''
      ].join('\n')
      const { text } = removeManagedKimiHooks(orphan, isManaged)
      expect(text).toContain('timeout = 10')
      expect(text).toContain('[[hooks]]')
      expect(text).not.toContain(START_MARKER)
    }
  })
})

describe('CRLF configs', () => {
  const userConfig = 'default_model = "kimi-k2.6"\r\n'

  it('keeps CRLF user bytes after an orphaned block', () => {
    const installed = install(userConfig)
    const orphaned = `${deleteEndMarker(installed)}\r\n[providers."mine"]\r\napi_key = "sk-secret"\r\n`
    const { text, changed } = removeManagedKimiHooks(orphaned, isManaged)
    expect(changed).toBe(true)
    expect(text).toContain('api_key = "sk-secret"')
    expect(text).not.toContain('agent-hooks/kimi-hook.sh')
    expect(text).not.toMatch(/[^\r]\n/)
  })
})

// #49505: Kimi drops its whole config when hooks is defined twice.
describe('inline hooks array', () => {
  const inline = [
    'default_model = "kimi-code/k3.1-pro"',
    `hooks = [{ event = "SessionStart", matcher = "^resume$", command = "${COMMAND}", timeout = 10 }]`,
    ''
  ].join('\n')

  it('refuses to append [[hooks]] tables Kimi would reject', () => {
    expect(applyManagedKimiHooks(inline, COMMAND, isManaged)).toBeNull()
    expect(applyManagedKimiHooks('[hooks]\nx = 1\n', COMMAND, isManaged)).toBeNull()
  })

  it('drops the block older installs appended beside the inline array', () => {
    const broken = `${inline}\n${buildManagedKimiHooksBlock(COMMAND)}\n`
    expect(applyManagedKimiHooks(broken, COMMAND, isManaged)).toEqual({
      text: inline,
      installed: false
    })
  })
})

describe('TOML basic-string command ownership', () => {
  const posixCommand = wrapPosixHookCommand('/home/u/.topo/agent-hooks/kimi-hook.sh')
  const isManagedPosix = createManagedCommandMatcher('kimi-hook.sh')
  const installPosix = (configText: string): string =>
    install(configText, posixCommand, isManagedPosix)

  it('counts every event in the POSIX block Topo writes', () => {
    const { events } = inspectManagedKimiHooks(
      buildManagedKimiHooksBlock(posixCommand),
      isManagedPosix
    )
    expect([...events].sort()).toEqual([...KIMI_HOOK_EVENTS].sort())
  })

  it('replaces the POSIX block on a second install instead of appending another', () => {
    const first = installPosix('default_model = "x"\n')
    const reinstalled = installPosix(deleteEndMarker(first))
    expect(reinstalled).toBe(first)
    expect(reinstalled.match(/^\[\[hooks\]\]$/gm)).toHaveLength(9)
  })
})

it('round-trips hook examples in a user template when removing the real block', () => {
  const user = [
    "template = '''",
    START_MARKER,
    '[[hooks]]',
    'event = "Stop"',
    'command = "/home/u/.topo/agent-hooks/kimi-hook.sh"',
    '# <<< topo-managed-kimi-hooks <<<',
    "'''",
    ''
  ].join('\r\n')

  expect(removeManagedKimiHooks(install(user), isManaged).text).toBe(user)
})

it('never splices a command-owned header away from a multiline value it cannot delimit', () => {
  const text = [
    '[[hooks]]',
    'command = "/home/u/.topo/agent-hooks/kimi-hook.sh"',
    'notes = """',
    '[[hooks]]',
    'event = "Stop"',
    '"""'
  ].join('\n')
  expect(removeManagedKimiHooks(text, isManaged)).toEqual({ text, changed: false })
})
