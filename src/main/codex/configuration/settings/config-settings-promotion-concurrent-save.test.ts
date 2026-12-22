import {
  mkdirSync,
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'
import {
  assertCodexLaunchSource,
  readCodexSettingsBaseline,
  writeCodexSettingsBaseline
} from './config-settings-baseline'
import { codexHomeStateKey } from '../homes/codex-home-state'
import { digestFileContent } from '../../../filesystem/file-content-observation'

const beforeWrite = vi.hoisted(() => vi.fn<(path: unknown) => void>())
const beforeRemove = vi.hoisted(() => vi.fn<(path: unknown) => void>())
const beforeMkdir = vi.hoisted(() => vi.fn<(path: unknown) => void>())

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
      beforeWrite(args[0])
      return fs.writeFileSync(...args)
    },
    rmSync(...args: Parameters<typeof fs.rmSync>) {
      beforeRemove(args[0])
      return fs.rmSync(...args)
    },
    mkdirSync(...args: Parameters<typeof fs.mkdirSync>) {
      beforeMkdir(args[0])
      return fs.mkdirSync(...args)
    }
  }
})

it('keeps a system setting saved after promotion planned a different value', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-codex-promotion-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    writeFileSync(runtimeConfig, 'model = "original"\n')
    writeFileSync(systemConfig, 'model = "original"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath, { systemHomePath })).toBe(true)
    writeFileSync(runtimeConfig, 'model = "tab"\n')

    beforeMkdir.mockImplementation((path) => {
      if (path === systemHomePath) {
        beforeMkdir.mockReset()
        writeFileSync(systemConfig, 'model = "newer"\n')
      }
    })

    expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)
    expect(readFileSync(systemConfig, 'utf8')).toBe('model = "newer"\n')
    expect(readFileSync(runtimeConfig, 'utf8')).toContain('model = "newer"')
  } finally {
    beforeMkdir.mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})

it('rejects a stale no-op baseline snapshot without overwriting a newer writer', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-baseline-cas-'))
  try {
    const runtime = join(root, 'managed')
    mkdirSync(runtime)
    expect(snapshotCodexRuntimeSettingsBaseline(runtime, { systemHomePath: root })).toBe(true)
    const baseline = readCodexSettingsBaseline(runtime)
    if (!baseline?.observed) {
      throw new Error('Missing baseline')
    }
    const path = join(runtime, '.orca-config-settings-baseline.json')
    const newer = baseline.observed.replace('"version": 3', '"version": 2')
    writeFileSync(path, newer)
    expect(() => writeCodexSettingsBaseline(runtime, baseline, baseline.observed)).toThrow(
      'baseline changed'
    )
    expect(readFileSync(path, 'utf8')).toBe(newer)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'blocks an unreadable successor instruction copy and acknowledges the source only after a successful retry',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-instruction-copy-'))
    const runtime = join(root, 'managed')
    const first = join(root, 'first')
    const second = join(root, 'second')
    const source = join(second, 'AGENTS.md')
    const sync = (systemHomePath: string) =>
      syncSystemConfigIntoManagedCodexHome({
        runtimeHomePath: runtime,
        systemHomePath,
        syncResources: true
      })
    try {
      for (const home of [runtime, first, second]) {
        mkdirSync(home)
      }
      writeFileSync(join(first, 'config.toml'), 'model = "A"\n')
      writeFileSync(join(second, 'config.toml'), 'model = "B"\n')
      expect(sync(first)).toBe(true)
      writeFileSync(join(runtime, 'AGENTS.md'), 'old instructions')
      mkdirSync(join(runtime, '.orca-resource-copies'), { recursive: true })
      writeFileSync(
        join(runtime, '.orca-resource-copies', 'AGENTS.md.json'),
        JSON.stringify({
          sourcePath: join(first, 'AGENTS.md'),
          digest: digestFileContent('old instructions')
        })
      )
      writeFileSync(source, 'new instructions')
      chmodSync(source, 0o000)
      expect(sync(second)).toBe(false)
      expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(
        codexHomeStateKey(first)
      )
      expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('old instructions')
      await expect(
        assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: second })
      ).rejects.toThrow('global instructions')
      chmodSync(source, 0o600)
      expect(sync(second)).toBe(true)
      expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(
        codexHomeStateKey(second)
      )
      expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('new instructions')
      chmodSync(source, 0o000)
      expect(sync(second)).toBe(true)
      await expect(
        assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: second })
      ).resolves.toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it.each([
  ['approval_policy = "on-request"\n', 'approval_policy = "never"\n'],
  [
    '[marketplaces.example]\nlast_updated = "2026-01-01T00:00:00Z"\nlast_revision = "old"\n',
    '[marketplaces.example]\nlast_updated = "2026-02-01T00:00:00Z"\nlast_revision = "new"\n'
  ]
])('keeps pending edits with the original home for %s', (original, edited) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-source-'))
  try {
    const runtimeHomePath = join(root, 'managed')
    const first = join(root, 'first')
    const second = join(root, 'second')
    const sync = (systemHomePath: string) =>
      syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })
    mkdirSync(runtimeHomePath)
    for (const home of [first, second]) {
      mkdirSync(home)
      writeFileSync(join(home, 'config.toml'), original)
    }
    expect(sync(first)).toBe(true)
    writeFileSync(join(runtimeHomePath, 'config.toml'), edited)
    expect(sync(second)).toBe(false)
    expect(readFileSync(join(second, 'config.toml'), 'utf8')).toBe(original)
    expect(sync(first)).toBe(true)
    expect(readFileSync(join(first, 'config.toml'), 'utf8')).toBe(edited)
    expect(sync(second)).toBe(true)
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain(original.trim())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['first', 'second'])(
  'recovers interrupted baseline publication on return to %s',
  (retry) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-handoff-'))
    try {
      const runtimeHomePath = join(root, 'managed')
      const runtime = join(runtimeHomePath, 'config.toml')
      const first = join(root, 'first')
      const second = join(root, 'second')
      const sync = (systemHomePath: string) =>
        syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })
      for (const home of [runtimeHomePath, first, second]) {
        mkdirSync(home)
      }
      writeFileSync(join(first, 'config.toml'), 'approval_policy = "on-request"\n')
      writeFileSync(join(second, 'config.toml'), 'approval_policy = "never"\n')
      expect(sync(first)).toBe(true)
      beforeWrite.mockImplementation((path) => {
        if (
          String(path).includes('.orca-config-settings-baseline.json') &&
          readFileSync(runtime, 'utf8').includes('"never"') &&
          readFileSync(
            join(runtimeHomePath, '.orca-config-settings-baseline.json'),
            'utf8'
          ).includes('"published": true')
        ) {
          throw new Error('interrupted baseline write')
        }
      })
      expect(sync(second)).toBe(false)
      beforeWrite.mockReset()
      expect(readFileSync(runtime, 'utf8')).toContain('approval_policy = "never"')
      if (retry === 'second') {
        writeFileSync(runtime, 'approval_policy = "untrusted"\n')
        expect(sync(first)).toBe(false)
        expect(sync(second)).toBe(true)
        expect(readFileSync(join(second, 'config.toml'), 'utf8')).toBe(
          'approval_policy = "untrusted"\n'
        )
      }
      expect(sync(first)).toBe(true)
      expect(readFileSync(join(first, 'config.toml'), 'utf8')).toBe(
        'approval_policy = "on-request"\n'
      )
      expect(readFileSync(runtime, 'utf8')).toContain('approval_policy = "on-request"')
    } finally {
      beforeWrite.mockReset()
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('keeps a concurrent save with the original source if the handoff rollback fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-abort-'))
  const runtimeHomePath = join(root, 'managed')
  const runtime = join(runtimeHomePath, 'config.toml')
  const first = join(root, 'first')
  const second = join(root, 'second')
  const sync = (systemHomePath: string) =>
    syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })
  try {
    for (const dir of [runtimeHomePath, first, second]) {
      mkdirSync(dir)
    }
    writeFileSync(join(first, 'config.toml'), 'approval_policy = "on-request"\n')
    writeFileSync(join(second, 'config.toml'), 'approval_policy = "never"\n')
    expect(sync(first)).toBe(true)
    beforeWrite.mockImplementation((path) => {
      if (String(path).includes('.orca-config-settings-baseline.json')) {
        if (readFileSync(runtime, 'utf8').includes('"untrusted"')) {
          throw new Error('interrupted rollback')
        }
        writeFileSync(runtime, 'approval_policy = "untrusted"\n')
      }
    })
    expect(sync(second)).toBe(false)
    beforeWrite.mockReset()
    expect(sync(second)).toBe(false)
    expect(sync(first)).toBe(true)
    expect(readFileSync(join(first, 'config.toml'), 'utf8')).toBe('approval_policy = "untrusted"\n')
    expect(readFileSync(join(second, 'config.toml'), 'utf8')).toBe('approval_policy = "never"\n')
  } finally {
    beforeWrite.mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})

it('does not promote old approvals when the journal cleanup fails after publication', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-journal-'))
  const runtimeHomePath = join(root, 'managed')
  const first = join(root, 'first')
  const second = join(root, 'second')
  const sync = (systemHomePath: string) =>
    syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })
  try {
    for (const dir of [runtimeHomePath, first, second]) {
      mkdirSync(dir)
    }
    writeFileSync(join(first, 'config.toml'), 'approval_policy = "never"\n')
    writeFileSync(join(second, 'config.toml'), 'approval_policy = "on-request"\n')
    expect(sync(first)).toBe(true)
    beforeRemove.mockImplementation((path) => {
      if (String(path).endsWith('.orca-config-settings-baseline.json.orca-guarded')) {
        beforeRemove.mockReset()
        throw new Error('interrupted journal cleanup')
      }
    })
    expect(sync(second)).toBe(false)
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('"never"')
    expect(sync(second)).toBe(true)
    expect(readFileSync(join(second, 'config.toml'), 'utf8')).toBe(
      'approval_policy = "on-request"\n'
    )
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('"on-request"')
  } finally {
    beforeRemove.mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps edits with the published source when a hard-link staging name survives cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-published-'))
  const runtimeHomePath = join(root, 'managed')
  const runtime = join(runtimeHomePath, 'config.toml')
  const first = join(root, 'first')
  const second = join(root, 'second')
  const sync = (systemHomePath: string) =>
    syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })
  try {
    for (const home of [runtimeHomePath, first, second]) {
      mkdirSync(home)
    }
    writeFileSync(join(first, 'config.toml'), 'model = "A"\n')
    writeFileSync(join(second, 'config.toml'), 'model = "B"\n')
    expect(sync(first)).toBe(true)
    beforeRemove.mockImplementation((path) => {
      if (String(path).startsWith(`${runtime}.`) && String(path).endsWith('.tmp')) {
        throw new Error('interrupted staging cleanup')
      }
    })
    expect(sync(second)).toBe(false)
    beforeRemove.mockReset()
    writeFileSync(`${runtime}.edit`, 'model = "C"\n')
    renameSync(`${runtime}.edit`, runtime)
    expect(sync(first)).toBe(false)
    expect(sync(second)).toBe(true)
    expect(readFileSync(join(first, 'config.toml'), 'utf8')).toBe('model = "A"\n')
    expect(readFileSync(join(second, 'config.toml'), 'utf8')).toBe('model = "C"\n')
  } finally {
    beforeRemove.mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([false, true])(
  'recovers a moved-aside runtime without overwriting a concurrent replacement: %s',
  (concurrent) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-held-runtime-'))
    const runtimeHomePath = join(root, 'managed')
    const first = join(root, 'first')
    const second = join(root, 'second')
    const runtime = join(runtimeHomePath, 'config.toml')
    const original = 'approval_policy = "on-request"\n'
    const next = 'approval_policy = "never"\n'
    const sync = () =>
      syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath: second })
    try {
      for (const home of [runtimeHomePath, first, second]) {
        mkdirSync(home)
      }
      writeFileSync(join(first, 'config.toml'), original)
      writeFileSync(join(second, 'config.toml'), next)
      expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath: first })).toBe(
        true
      )
      const baselinePath = join(runtimeHomePath, '.orca-config-settings-baseline.json')
      const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
      baseline.pendingSourceChange = {
        stagedFile: 'config.toml.42.00000000-0000-0000-0000-000000000001.tmp',
        before: digestFileContent(readFileSync(runtime)),
        after: digestFileContent(next),
        settings: { approval_policy: '"never"' },
        registrations: {},
        sourceHomeKey: codexHomeStateKey(second),
        mcpServers: [],
        mcpServerRoot: false
      }
      writeFileSync(baselinePath, JSON.stringify(baseline))
      renameSync(runtime, `${runtime}.orca-guarded`)
      if (concurrent) {
        writeFileSync(runtime, 'approval_policy = "untrusted"\n')
        expect(sync()).toBe(false)
        expect(readFileSync(runtime, 'utf8')).toBe('approval_policy = "untrusted"\n')
      } else {
        expect(sync()).toBe(true)
        expect(readFileSync(runtime, 'utf8')).toContain('approval_policy = "never"')
      }
      expect(readFileSync(join(first, 'config.toml'), 'utf8')).toBe(original)
      expect(readFileSync(join(second, 'config.toml'), 'utf8')).toBe(next)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'retains legacy instruction provenance across an unreadable source retry',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-resources-'))
    const runtimeHomePath = join(root, 'managed')
    const first = join(root, 'first')
    const second = join(root, 'second')
    const sync = (systemHomePath: string) =>
      syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath, syncResources: true })
    try {
      for (const home of [runtimeHomePath, first, second]) {
        mkdirSync(home)
      }
      writeFileSync(join(first, 'config.toml'), 'model = "A"\n')
      writeFileSync(join(second, 'config.toml'), 'model = "B"\n')
      writeFileSync(join(first, 'AGENTS.md'), 'instructions A')
      expect(sync(first)).toBe(true)
      rmSync(join(runtimeHomePath, '.orca-resource-copies', 'AGENTS.md.json'))
      const nextInstructions = join(second, 'AGENTS.md')
      symlinkSync(nextInstructions, nextInstructions)
      expect(sync(second)).toBe(false)
      await expect(
        assertCodexLaunchSource({ runtimeHomePath, systemHomePath: second })
      ).rejects.toThrow('global instructions')
      expect(readFileSync(join(runtimeHomePath, 'AGENTS.md'), 'utf8')).toBe('instructions A')
      rmSync(nextInstructions)
      writeFileSync(nextInstructions, 'instructions B')
      expect(sync(second)).toBe(true)
      await expect(
        assertCodexLaunchSource({ runtimeHomePath, systemHomePath: second })
      ).resolves.toBeUndefined()
      expect(readFileSync(join(runtimeHomePath, 'AGENTS.md'), 'utf8')).toBe('instructions B')
      expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "B"')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
