import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstatSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { escapeRegex } from '#shared/text/regex-escaping'
import {
  CodexConfigTomlRefusedError,
  readHookTrustEntries,
  upsertHookTrustEntries,
  type CodexTrustEntry
} from './config-toml-trust'
import type * as TomlAtomicWrite from '../../configuration/toml/config-toml-atomic-write'
import { escapeTomlBasicString as escapeTomlString } from '../../configuration/toml/config-toml-syntax'
import {
  createTrustConfigFixture,
  removeTrustConfigFixture
} from './config-toml-trust-test-fixtures'

const beforePublish = vi.hoisted(() => {
  const state: { run: ((path: string) => void) | null } = { run: null }
  return state
})

vi.mock('../../configuration/toml/config-toml-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof TomlAtomicWrite>()
  return {
    ...actual,
    writeTomlConfigAtomically: (...args: Parameters<typeof actual.writeTomlConfigAtomically>) => {
      const run = beforePublish.run
      beforePublish.run = null
      run?.(args[0])
      return actual.writeTomlConfigAtomically(...args)
    }
  }
})

let tmpDir: string
let configPath: string

beforeEach(() => {
  const fixture = createTrustConfigFixture()
  tmpDir = fixture.tmpDir
  configPath = fixture.configPath
})

afterEach(() => {
  beforePublish.run = null
  removeTrustConfigFixture(tmpDir)
})

describe('upsertHookTrustEntries', () => {
  it('keeps a save that lands after Orca read the config and adds the approval on top of it', () => {
    writeFileSync(configPath, 'model = "a"\n', 'utf-8')
    beforePublish.run = (path) => writeFileSync(path, 'model = "b"\n', 'utf-8')

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'stop',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo stop',
        trustedHash: 'sha256:NEW'
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written.startsWith('model = "b"\n')).toBe(true)
    expect(written).toContain('trusted_hash = "sha256:NEW"')
  })

  it.each([
    {
      name: 'followed by another table',
      sourcePath: '/home/me/.codex/hooks.json',
      original: [
        '[hooks.state."/home/me/.codex/hooks.json:stop:0:0"]',
        'enabled = true',
        'trusted_hash = "sha256:KEEP"',
        '',
        '[features]',
        'daemon_auto_start = false',
        ''
      ].join('\n')
    },
    {
      name: 'with both Windows spellings ending the file',
      sourcePath: 'C:\\Users\\me\\.codex\\hooks.json',
      original: [
        'model = "B"',
        '',
        '[hooks.state]',
        '',
        "[hooks.state.'C:\\Users\\me\\.codex\\hooks.json:stop:0:0']",
        'enabled = true',
        'trusted_hash = "sha256:KEEP"',
        '',
        "[hooks.state.'C:/Users/me/.codex/hooks.json:stop:0:0']",
        'enabled = true',
        'trusted_hash = "sha256:KEEP"',
        ''
      ].join('\n')
    },
    {
      name: 'with both Windows spellings separated by another table',
      sourcePath: 'C:\\Users\\me\\.codex\\hooks.json',
      original: [
        'model = "B"',
        '',
        '[hooks.state]',
        '',
        "[hooks.state.'C:\\Users\\me\\.codex\\hooks.json:stop:0:0']",
        'enabled = true',
        'trusted_hash = "sha256:KEEP"',
        '',
        '[features]',
        'daemon_auto_start = false',
        '',
        "[hooks.state.'C:/Users/me/.codex/hooks.json:stop:0:0']",
        'enabled = true',
        'trusted_hash = "sha256:KEEP"',
        ''
      ].join('\n')
    },
    {
      name: 'followed by a comment before the next table',
      sourcePath: '/home/me/.codex/hooks.json',
      original: [
        '[hooks.state."/home/me/.codex/hooks.json:stop:0:0"]',
        'enabled = true',
        'trusted_hash = "sha256:KEEP"',
        '',
        '# user note before next section',
        '[features]',
        'daemon_auto_start = false',
        ''
      ].join('\n')
    }
  ])('leaves an unchanged approval $name byte-identical', ({ sourcePath, original }) => {
    writeFileSync(configPath, original, 'utf-8')

    upsertHookTrustEntries(configPath, [
      {
        sourcePath,
        eventLabel: 'stop',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo stop',
        trustedHash: 'sha256:KEEP',
        enabled: true
      }
    ])

    expect(readFileSync(configPath, 'utf-8')).toBe(original)
  })

  it('places a missing Windows spelling next to its existing table before a later unfinished value', () => {
    const original = [
      "[hooks.state.'C:\\Users\\me\\.codex\\hooks.json:stop:0:0']",
      'enabled = true',
      'trusted_hash = "sha256:OLD"',
      '[features]',
      'note = """',
      ''
    ].join('\n')
    writeFileSync(configPath, original, 'utf-8')
    const entry: CodexTrustEntry = {
      sourcePath: 'C:\\Users\\me\\.codex\\hooks.json',
      eventLabel: 'stop',
      groupIndex: 0,
      handlerIndex: 0,
      command: 'echo stop',
      trustedHash: 'sha256:NEW',
      enabled: true
    }

    upsertHookTrustEntries(configPath, [entry])
    const afterFirst = readFileSync(configPath, 'utf-8')
    upsertHookTrustEntries(configPath, [entry])
    const afterSecond = readFileSync(configPath, 'utf-8')

    expect(afterSecond).toBe(afterFirst)
    expect(afterFirst).toBe(
      [
        '[hooks.state]',
        '',
        "[hooks.state.'C:\\Users\\me\\.codex\\hooks.json:stop:0:0']",
        'enabled = true',
        'trusted_hash = "sha256:NEW"',
        '',
        "[hooks.state.'C:/Users/me/.codex/hooks.json:stop:0:0']",
        'enabled = true',
        'trusted_hash = "sha256:NEW"',
        '[features]',
        'note = """',
        ''
      ].join('\n')
    )
  })

  it('collapses duplicate blocks for the same hook key while preserving unrelated hook state', () => {
    const sourcePath = 'C:\\Users\\me\\AppData\\Roaming\\orca\\codex-runtime-home\\home\\hooks.json'
    const key = `${sourcePath}:session_start:0:0`
    const unrelatedSourcePath =
      'C:\\Users\\me\\AppData\\Roaming\\orca\\codex-runtime-home\\home\\hooks.json'
    const unrelatedKey = `${unrelatedSourcePath}:stop:0:0`
    const original = [
      `[hooks.state."${escapeTomlString(key)}"]`,
      'enabled = true',
      'trusted_hash = "sha256:STALE1"',
      '',
      `[hooks.state."${escapeTomlString(unrelatedKey)}"]`,
      'enabled = true',
      'trusted_hash = "sha256:KEEP"',
      '',
      `[hooks.state."${escapeTomlString(key)}"]`,
      'enabled = false',
      'trusted_hash = "sha256:STALE2"',
      ''
    ].join('\r\n')
    writeFileSync(configPath, original, 'utf-8')

    const entry: CodexTrustEntry = {
      sourcePath,
      eventLabel: 'session_start',
      groupIndex: 0,
      handlerIndex: 0,
      command: 'echo session'
    }
    upsertHookTrustEntries(configPath, [entry])

    const written = readFileSync(configPath, 'utf-8')
    const duplicateKeyOccurrences = written.match(
      new RegExp(`\\[hooks\\.state\\.'${escapeRegex(key)}'\\]`, 'g')
    )
    expect(duplicateKeyOccurrences).toHaveLength(1)
    expect(written).toContain(`[hooks.state."${escapeTomlString(unrelatedKey)}"]`)
    expect(written).toContain('trusted_hash = "sha256:KEEP"')
    expect(written).toContain('enabled = false')
    expect(written).not.toContain('STALE1')
    expect(written).not.toContain('STALE2')
  })

  it.skipIf(process.platform === 'win32')('does not follow an existing .bak symlink', () => {
    const original = 'model = "old"\n'
    const backupTarget = join(tmpDir, 'dotfiles-config-backup.toml')
    writeFileSync(configPath, original, 'utf-8')
    writeFileSync(backupTarget, 'pristine backup target\n', 'utf-8')
    symlinkSync(backupTarget, `${configPath}.bak`)

    expect(() =>
      upsertHookTrustEntries(configPath, [
        {
          sourcePath: '/x/hooks.json',
          eventLabel: 'pre_tool_use',
          groupIndex: 0,
          handlerIndex: 0,
          command: 'echo'
        }
      ])
    ).toThrow('Refusing to overwrite symlinked backup')

    expect(readFileSync(configPath, 'utf-8')).toBe(original)
    expect(lstatSync(`${configPath}.bak`).isSymbolicLink()).toBe(true)
    expect(readFileSync(backupTarget, 'utf-8')).toBe('pristine backup target\n')
  })

  it('does not treat the target hook header inside a multi-line basic string as a duplicate', () => {
    const key = '/x/hooks.json:pre_tool_use:0:0'
    const original = [
      `[hooks.state."${key}"]`,
      'enabled = true',
      'trusted_hash = "sha256:STALE"',
      '',
      '[notes]',
      'body = """',
      `[hooks.state."${key}"]`,
      'is only documentation here.',
      '"""',
      ''
    ].join('\n')
    writeFileSync(configPath, original, 'utf-8')

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/x/hooks.json',
        eventLabel: 'pre_tool_use',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo'
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written).toContain(
      ['body = """', `[hooks.state."${key}"]`, 'is only documentation here.', '"""'].join('\n')
    )
    expect(written).toContain('[notes]')
    expect(written).not.toContain('sha256:STALE')
  })
})
describe('upsertHookTrustEntries with array-of-tables boundaries', () => {
  it('stops the replacement at a following [[array.of.tables]] header', () => {
    const key = '/x/hooks.json:pre_tool_use:0:0'
    const original = [
      `[hooks.state."${key}"]`,
      'enabled = true',
      'trusted_hash = "sha256:STALE"',
      '',
      '[[products]]',
      'name = "thing"',
      ''
    ].join('\n')
    writeFileSync(configPath, original, 'utf-8')

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/x/hooks.json',
        eventLabel: 'pre_tool_use',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo'
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written).not.toContain('STALE')
    expect(written).toContain('[[products]]')
    expect(written).toContain('name = "thing"')
  })
})

describe('upsertHookTrustEntries batch order', () => {
  const entry = (eventLabel: 'pre_tool_use' | 'stop', trustedHash: string): CodexTrustEntry => ({
    sourcePath: '/x/hooks.json',
    eventLabel,
    groupIndex: 0,
    handlerIndex: 0,
    command: 'echo',
    trustedHash
  })

  it('replaces an open multiline approval in place before appending new approvals', () => {
    writeFileSync(
      configPath,
      '[hooks.state."/x/hooks.json:pre_tool_use:0:0"]\nnote = """\n',
      'utf-8'
    )

    upsertHookTrustEntries(configPath, [
      { ...entry('stop', 'B'), enabled: false },
      entry('pre_tool_use', 'A')
    ])

    expect(readFileSync(configPath, 'utf-8')).toBe(
      [
        '[hooks.state."/x/hooks.json:pre_tool_use:0:0"]',
        'enabled = true',
        'trusted_hash = "A"',
        '',
        '[hooks.state."/x/hooks.json:stop:0:0"]',
        'enabled = false',
        'trusted_hash = "B"',
        ''
      ].join('\n')
    )
  })
})

describe('upsertHookTrustEntries inline and dotted entries', () => {
  it('updates an inline entry inside [hooks.state] in place while preserving comments, extra fields, and disabled state', () => {
    const key = '/home/me/.codex/hooks.json:session_start:0:0'
    const original = [
      'model = "m"',
      '',
      '[hooks.state]',
      `"${key}" = { enabled = false, trusted_hash = "sha256:OLD", note = "keep" } # user comment`,
      ''
    ].join('\n')
    writeFileSync(configPath, original, 'utf-8')

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo r',
        trustedHash: 'sha256:NEW'
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written).toBe(
      [
        'model = "m"',
        '',
        '[hooks.state]',
        `"${key}" = { enabled = false, trusted_hash = "sha256:NEW", note = "keep" } # user comment`,
        ''
      ].join('\n')
    )
    expect(readHookTrustEntries(configPath).get(key)).toEqual({
      trustedHash: 'sha256:NEW',
      enabled: false
    })
  })

  it('leaves an unchanged inline approval byte-identical', () => {
    const key = '/home/me/.codex/hooks.json:session_start:0:0'
    const original = [
      '[hooks.state]',
      `"${key}" = { enabled = true, trusted_hash = "sha256:KEEP" }`,
      ''
    ].join('\n')
    writeFileSync(configPath, original, 'utf-8')

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo r',
        trustedHash: 'sha256:KEEP',
        enabled: true
      }
    ])

    expect(readFileSync(configPath, 'utf-8')).toBe(original)
  })

  it('adds missing fields to root-level inline entries alongside regular tables', () => {
    const key0 = '/home/me/.codex/hooks.json:session_start:0:0'
    const key2 = '/home/me/.codex/hooks.json:session_start:2:0'
    writeFileSync(
      configPath,
      [
        `hooks.state."${key0}" = { trusted_hash = "sha256:OLD0" }`,
        '',
        `[hooks.state."${key2}"]`,
        'enabled = true',
        'trusted_hash = "sha256:OLD2"',
        ''
      ].join('\n'),
      'utf-8'
    )

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo 0',
        trustedHash: 'sha256:NEW0',
        enabled: false
      },
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 2,
        handlerIndex: 0,
        command: 'echo 2',
        trustedHash: 'sha256:NEW2',
        enabled: true
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written).toContain(
      `hooks.state."${key0}" = { trusted_hash = "sha256:NEW0", enabled = false }`
    )
    expect(written).toContain(
      `[hooks.state."${key2}"]\nenabled = true\ntrusted_hash = "sha256:NEW2"`
    )
    const entries = readHookTrustEntries(configPath)
    expect(entries.get(key0)).toEqual({ trustedHash: 'sha256:NEW0', enabled: false })
    expect(entries.get(key2)).toEqual({ trustedHash: 'sha256:NEW2', enabled: true })
  })

  it('adds missing fields to multiline inline entries under [hooks] alongside regular tables', () => {
    const key1 = '/home/me/.codex/hooks.json:session_start:1:0'
    const key2 = '/home/me/.codex/hooks.json:session_start:2:0'
    writeFileSync(
      configPath,
      [
        '[hooks]',
        `state."${key1}" = {`,
        '  trusted_hash = "sha256:OLD1",',
        '}',
        '',
        `[hooks.state."${key2}"]`,
        'enabled = true',
        'trusted_hash = "sha256:OLD2"',
        ''
      ].join('\n'),
      'utf-8'
    )

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 1,
        handlerIndex: 0,
        command: 'echo 1',
        trustedHash: 'sha256:NEW1',
        enabled: true
      },
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 2,
        handlerIndex: 0,
        command: 'echo 2',
        trustedHash: 'sha256:NEW2',
        enabled: true
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written).toContain(
      `state."${key1}" = {\n  trusted_hash = "sha256:NEW1",\n  enabled = true,\n}`
    )
    expect(written).toContain(
      `[hooks.state."${key2}"]\nenabled = true\ntrusted_hash = "sha256:NEW2"`
    )
    const entries = readHookTrustEntries(configPath)
    expect(entries.get(key1)).toEqual({ trustedHash: 'sha256:NEW1', enabled: true })
    expect(entries.get(key2)).toEqual({ trustedHash: 'sha256:NEW2', enabled: true })
  })

  it('updates dotted-key entries in place and inserts missing dotted fields', () => {
    const key0 = '/home/me/.codex/hooks.json:session_start:0:0'
    const key1 = '/home/me/.codex/hooks.json:session_start:1:0'
    writeFileSync(
      configPath,
      [
        '[hooks.state]',
        `"${key0}".trusted_hash = "sha256:OLD0" # keep comment`,
        `"${key1}".enabled = false`,
        `"${key1}".trusted_hash = "sha256:OLD1"`,
        ''
      ].join('\n'),
      'utf-8'
    )

    upsertHookTrustEntries(configPath, [
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo 0',
        trustedHash: 'sha256:NEW0',
        enabled: false
      },
      {
        sourcePath: '/home/me/.codex/hooks.json',
        eventLabel: 'session_start',
        groupIndex: 1,
        handlerIndex: 0,
        command: 'echo 1',
        trustedHash: 'sha256:NEW1',
        enabled: true
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written).toBe(
      [
        '[hooks.state]',
        `"${key0}".trusted_hash = "sha256:NEW0" # keep comment`,
        `"${key0}".enabled = false`,
        `"${key1}".enabled = true`,
        `"${key1}".trusted_hash = "sha256:NEW1"`,
        ''
      ].join('\n')
    )
    const entries = readHookTrustEntries(configPath)
    expect(entries.get(key0)).toEqual({ trustedHash: 'sha256:NEW0', enabled: false })
    expect(entries.get(key1)).toEqual({ trustedHash: 'sha256:NEW1', enabled: true })
  })

  it('updates Windows inline entries in place without inserting a conflicting [hooks.state] header', () => {
    const sourcePath = 'C:\\Users\\me\\.codex\\hooks.json'
    const winKey = `${sourcePath}:session_start:0:0`
    const slashKey = 'C:/Users/me/.codex/hooks.json:session_start:0:0'
    writeFileSync(
      configPath,
      `hooks.state.'${winKey}' = { enabled = true, trusted_hash = "sha256:OLD" }\n`,
      'utf-8'
    )

    upsertHookTrustEntries(configPath, [
      {
        sourcePath,
        eventLabel: 'session_start',
        groupIndex: 0,
        handlerIndex: 0,
        command: 'echo win',
        trustedHash: 'sha256:NEW',
        enabled: false
      }
    ])

    const written = readFileSync(configPath, 'utf-8')
    expect(written).toBe(
      [
        `hooks.state.'${winKey}' = { enabled = false, trusted_hash = "sha256:NEW" }`,
        `hooks.state.'${slashKey}' = { enabled = false, trusted_hash = "sha256:NEW" }`,
        ''
      ].join('\n')
    )
    expect(readHookTrustEntries(configPath).get(winKey)).toEqual({
      trustedHash: 'sha256:NEW',
      enabled: false
    })
  })

  it('still refuses appending a new table when hooks.state itself is an inline table', () => {
    const existingKey = '/home/me/.codex/hooks.json:session_start:0:0'
    const original = `hooks.state = { "${existingKey}" = { enabled = true, trusted_hash = "sha256:OLD" } }\n`
    writeFileSync(configPath, original, 'utf-8')

    expect(() =>
      upsertHookTrustEntries(configPath, [
        {
          sourcePath: '/home/me/.codex/hooks.json',
          eventLabel: 'session_start',
          groupIndex: 1,
          handlerIndex: 0,
          command: 'echo new',
          trustedHash: 'sha256:NEW',
          enabled: true
        }
      ])
    ).toThrow(CodexConfigTomlRefusedError)
    expect(readFileSync(configPath, 'utf-8')).toBe(original)
  })
})
