import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstatSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { escapeRegex } from '../../../../shared/text/regex-escaping'
import { upsertHookTrustEntries, type CodexTrustEntry } from './config-toml-trust'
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
