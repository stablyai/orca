import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { digestFileContent } from '../../../filesystem/file-content-observation'
import { codexHomeStateKey } from '../homes/codex-home-state'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { assertCodexLaunchSource, readCodexSettingsBaseline } from './config-settings-baseline'

const deniedSymlink = vi.hoisted(() => ({
  target: '',
  race: false,
  renameTarget: '',
  readTarget: '',
  cleanupFails: false,
  replaceReservation: false
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readFileSync(...args: Parameters<typeof actual.readFileSync>) {
      if (args[0] === deniedSymlink.readTarget) {
        throw Object.assign(new Error('Source unreadable'), { code: 'EACCES' })
      }
      return actual.readFileSync(...args)
    },
    renameSync(...args: Parameters<typeof actual.renameSync>) {
      if (args[1] === deniedSymlink.renameTarget) {
        if (deniedSymlink.replaceReservation) {
          actual.renameSync(args[1], `${args[1]}.reserved`)
          actual.mkdirSync(args[1])
          actual.writeFileSync(join(String(args[1]), 'private'), 'mine')
        }
        throw Object.assign(new Error('Publication denied'), { code: 'EACCES' })
      }
      return actual.renameSync(...args)
    },
    rmdirSync(...args: Parameters<typeof actual.rmdirSync>) {
      if (args[0] === deniedSymlink.target && deniedSymlink.cleanupFails) {
        throw Object.assign(new Error('Cleanup denied'), { code: 'EACCES' })
      }
      return actual.rmdirSync(...args)
    },
    cpSync(...args: Parameters<typeof actual.cpSync>) {
      actual.cpSync(...args)
      if (deniedSymlink.race && String(args[1]).startsWith(`${deniedSymlink.target}.orca-`)) {
        if (actual.statSync(args[0]).isDirectory()) {
          actual.mkdirSync(deniedSymlink.target)
        } else {
          actual.writeFileSync(deniedSymlink.target, 'private')
        }
      }
    },
    symlinkSync(...args: Parameters<typeof actual.symlinkSync>) {
      if (args[1] === deniedSymlink.target) {
        throw Object.assign(new Error('File symlink privilege unavailable'), { code: 'EPERM' })
      }
      return actual.symlinkSync(...args)
    }
  }
})

let root: string
let runtime: string
let first: string
let second: string
const sync = (systemHomePath: string) =>
  syncSystemConfigIntoManagedCodexHome({
    runtimeHomePath: runtime,
    systemHomePath,
    syncResources: true
  })
const markerPath = (entry = 'AGENTS.md') => join(runtime, '.orca-resource-copies', `${entry}.json`)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-resource-handoff-'))
  runtime = join(root, 'managed')
  first = join(root, 'first')
  second = join(root, 'second')
  for (const home of [runtime, first, second]) {
    mkdirSync(home)
  }
  writeFileSync(join(first, 'config.toml'), 'model = "A"\n')
  writeFileSync(join(second, 'config.toml'), 'model = "B"\n')
})

afterEach(() => {
  deniedSymlink.target = ''
  deniedSymlink.race = false
  deniedSymlink.renameTarget = ''
  deniedSymlink.readTarget = ''
  deniedSymlink.cleanupFails = false
  deniedSymlink.replaceReservation = false
  rmSync(root, { recursive: true, force: true })
})

function seedInstructionCopy(digest: boolean): void {
  writeFileSync(join(first, 'AGENTS.md'), 'instructions A')
  writeFileSync(join(second, 'AGENTS.md'), 'instructions B')
  expect(sync(first)).toBe(true)
  rmSync(join(runtime, 'AGENTS.md'))
  writeFileSync(join(runtime, 'AGENTS.md'), 'instructions A')
  writeFileSync(
    markerPath(),
    JSON.stringify({
      sourcePath: join(first, 'AGENTS.md'),
      ...(digest && { digest: digestFileContent('instructions A') })
    })
  )
}

it('migrates unmarked previous-home resource links without replacing unrelated links', () => {
  const entries = ['skills', 'hooks', 'plugins', join('.tmp', 'bundled-marketplaces')]
  for (const home of [first, second]) {
    for (const entry of entries) {
      mkdirSync(join(home, entry), { recursive: true })
      writeFileSync(join(home, entry, 'source'), home === first ? 'A' : 'B')
    }
  }
  expect(sync(first)).toBe(true)
  for (const entry of entries) {
    rmSync(markerPath(entry))
  }
  const external = join(root, 'user-plugins')
  mkdirSync(external)
  writeFileSync(join(external, 'source'), 'private')
  rmSync(join(runtime, 'plugins'))
  symlinkSync(external, join(runtime, 'plugins'), 'junction')
  expect(sync(second)).toBe(true)
  for (const entry of ['skills', 'hooks', join('.tmp', 'bundled-marketplaces')]) {
    expect(realpathSync(join(runtime, entry))).toBe(realpathSync(join(second, entry)))
    expect(readFileSync(join(runtime, entry, 'source'), 'utf8')).toBe('B')
  }
  expect(realpathSync(join(runtime, 'plugins'))).toBe(realpathSync(external))
  expect(readFileSync(join(runtime, 'plugins', 'source'), 'utf8')).toBe('private')
})

it.each([false, true])(
  'verifies legacy instruction copies and preserves digest-proven private edits: %s',
  (edited) => {
    seedInstructionCopy(edited)
    if (edited) {
      writeFileSync(join(runtime, 'AGENTS.md'), 'private instructions')
    }
    expect(sync(second)).toBe(true)
    expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe(
      edited ? 'private instructions' : 'instructions B'
    )
    expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(
      codexHomeStateKey(second)
    )
  }
)

it('keeps a legacy copy migration pending until its original source can be verified', async () => {
  seedInstructionCopy(false)
  rmSync(join(first, 'AGENTS.md'))
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('instructions A')
  expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(codexHomeStateKey(first))
  await expect(
    assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: second })
  ).rejects.toThrow('global instructions')
  writeFileSync(join(first, 'AGENTS.md'), 'instructions A')
  expect(sync(second)).toBe(true)
  expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('instructions B')
})

it('advances legacy copy ownership even when instructions are unchanged between homes', () => {
  seedInstructionCopy(false)
  writeFileSync(join(second, 'AGENTS.md'), 'instructions A')
  expect(sync(second)).toBe(true)
  writeFileSync(join(second, 'AGENTS.md'), 'refreshed instructions')
  expect(sync(second)).toBe(true)
  expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('refreshed instructions')
  writeFileSync(join(first, 'AGENTS.md'), 'returned instructions')
  expect(sync(first)).toBe(true)
  expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('returned instructions')
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['marker', 'copy'])(
  'does not acknowledge indeterminate instruction ownership: %s',
  async (denied) => {
    seedInstructionCopy(true)
    const path = denied === 'marker' ? markerPath() : join(runtime, 'AGENTS.md')
    chmodSync(path, 0o000)
    try {
      expect(sync(second)).toBe(false)
      expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(
        codexHomeStateKey(first)
      )
      await expect(
        assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: second })
      ).rejects.toThrow('global instructions')
    } finally {
      chmodSync(path, 0o600)
    }
    expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('instructions A')
    expect(sync(second)).toBe(true)
    expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('instructions B')
  }
)

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'refuses an unreadable new instruction source before replacing the previous link',
  async () => {
    writeFileSync(join(first, 'AGENTS.md'), 'instructions A')
    const source = join(second, 'AGENTS.md')
    const target = join(runtime, 'AGENTS.md')
    writeFileSync(source, 'instructions B')
    expect(sync(first)).toBe(true)
    chmodSync(source, 0o000)
    try {
      expect(sync(second)).toBe(false)
      expect(readFileSync(target, 'utf8')).toBe('instructions A')
      expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(
        codexHomeStateKey(first)
      )
      await expect(
        assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: second })
      ).rejects.toThrow('global instructions')
    } finally {
      chmodSync(source, 0o600)
    }
    deniedSymlink.target = target
    expect(sync(second)).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('instructions B')
    expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(
      codexHomeStateKey(second)
    )
  }
)

it('preserves an ambiguous legacy copy without acknowledging a changed original', () => {
  seedInstructionCopy(false)
  writeFileSync(join(first, 'AGENTS.md'), 'updated A')
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('instructions A')
  expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(codexHomeStateKey(first))
})

it.skipIf(process.platform === 'win32')(
  'upgrades a Windows-spelled legacy marker using the guest path',
  () => {
    seedInstructionCopy(false)
    writeFileSync(
      markerPath(),
      JSON.stringify({ sourcePath: `//wsl.localhost/Ubuntu${join(first, 'AGENTS.md')}` })
    )
    expect(sync(first)).toBe(true)
    writeFileSync(join(first, 'AGENTS.md'), 'updated A')
    expect(sync(first)).toBe(true)
    expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('updated A')
  }
)

it('requires unverifiable marketplace copies to be moved aside before switching homes', () => {
  const entry = join('.tmp', 'bundled-marketplaces')
  deniedSymlink.target = join(runtime, entry)
  for (const home of [first, second]) {
    mkdirSync(join(home, entry), { recursive: true })
    writeFileSync(join(home, entry, 'source'), home === first ? 'A' : 'B')
  }
  expect(sync(first)).toBe(true)
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(runtime, entry, 'source'), 'utf8')).toBe('A')
  rmSync(join(runtime, entry), { recursive: true })
  expect(sync(second)).toBe(true)
  expect(readFileSync(join(runtime, entry, 'source'), 'utf8')).toBe('B')
})

it('keeps a switch pending when a marked skills directory may contain private changes', () => {
  const target = join(runtime, 'skills')
  deniedSymlink.target = target
  mkdirSync(join(first, 'skills'))
  expect(sync(first)).toBe(true)
  writeFileSync(join(target, 'private'), 'mine')
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(target, 'private'), 'utf8')).toBe('mine')
  expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(codexHomeStateKey(first))
  rmSync(target, { recursive: true })
  expect(sync(second)).toBe(true)
})

it('keeps an intermediate marketplace copy pending until it can be safely replaced', () => {
  const entry = join('.tmp', 'bundled-marketplaces')
  deniedSymlink.target = join(runtime, entry)
  const third = join(root, 'third')
  for (const home of [first, second, third]) {
    mkdirSync(join(home, entry), { recursive: true })
    writeFileSync(join(home, entry, 'source'), home)
  }
  writeFileSync(join(third, 'config.toml'), 'model = "C"\n')
  writeFileSync(join(second, 'AGENTS.md'), 'B')
  expect(sync(first)).toBe(true)
  rmSync(join(runtime, entry), { recursive: true })
  deniedSymlink.readTarget = join(second, 'AGENTS.md')
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(runtime, entry, 'source'), 'utf8')).toBe(second)
  expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(codexHomeStateKey(first))
  deniedSymlink.readTarget = ''
  expect(sync(third)).toBe(false)
  expect(readFileSync(join(runtime, entry, 'source'), 'utf8')).toBe(second)
  rmSync(join(runtime, entry), { recursive: true })
  expect(sync(third)).toBe(true)
  expect(readFileSync(join(runtime, entry, 'source'), 'utf8')).toBe(third)
})

it.each(['file', 'directory'])('preserves a concurrent %s during fallback publication', (kind) => {
  expect(sync(first)).toBe(true)
  const target = join(runtime, 'plugins')
  const source = join(second, 'plugins')
  if (kind === 'file') {
    writeFileSync(source, 'B')
  } else {
    mkdirSync(source)
    writeFileSync(join(source, 'plugin'), 'B')
  }
  deniedSymlink.target = target
  deniedSymlink.race = true
  expect(sync(second)).toBe(false)
  if (kind === 'file') {
    expect(readFileSync(target, 'utf8')).toBe('private')
  } else {
    expect(readdirSync(target)).toEqual([])
  }
})

it('does not claim a restored marketplace directory using another copy’s marker', () => {
  const entry = join('.tmp', 'bundled-marketplaces')
  const target = join(runtime, entry)
  mkdirSync(join(first, entry), { recursive: true })
  deniedSymlink.target = target
  expect(sync(first)).toBe(true)
  renameSync(target, join(root, 'unpublished'))
  mkdirSync(target)
  writeFileSync(join(target, 'private'), 'mine')
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(target, 'private'), 'utf8')).toBe('mine')
})

it('preserves same-source directory edits without treating filesystem identity as content proof', () => {
  const target = join(runtime, 'plugins')
  deniedSymlink.target = target
  mkdirSync(join(first, 'plugins'))
  writeFileSync(join(first, 'plugins', 'plugin'), 'A')
  expect(sync(first)).toBe(true)
  writeFileSync(join(target, 'plugin'), 'private')
  expect(sync(first)).toBe(true)
  expect(readFileSync(join(target, 'plugin'), 'utf8')).toBe('private')
})

it('refuses returning to the acknowledged home while an intermediate resource copy remains', async () => {
  const target = join(runtime, 'plugins')
  deniedSymlink.target = target
  mkdirSync(join(second, 'plugins'))
  writeFileSync(join(second, 'plugins', 'plugin'), 'B')
  writeFileSync(join(second, 'AGENTS.md'), 'B')
  expect(sync(first)).toBe(true)
  deniedSymlink.readTarget = join(second, 'AGENTS.md')
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(target, 'plugin'), 'utf8')).toBe('B')
  expect(readCodexSettingsBaseline(runtime)?.resourceReconciliationPending).toBe(true)
  deniedSymlink.readTarget = ''
  expect(sync(first)).toBe(false)
  await expect(
    assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: first })
  ).rejects.toThrow('global instructions')
  rmSync(target, { recursive: true })
  expect(sync(first)).toBe(true)
  await expect(
    assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: first })
  ).resolves.toBeUndefined()
})

it('requires rule restoration after an interrupted switch even on return to the original home', async () => {
  for (const home of [first, second]) {
    mkdirSync(join(home, 'rules'))
  }
  writeFileSync(join(first, 'rules', 'a.rules'), 'restriction A')
  writeFileSync(join(second, 'rules', 'b.rules'), 'approval B')
  expect(sync(first)).toBe(true)
  deniedSymlink.renameTarget = join(runtime, 'rules', '_orca-global-b.rules')
  expect(sync(second)).toBe(false)
  expect(readdirSync(join(runtime, 'rules'))).toEqual([])
  deniedSymlink.renameTarget = ''
  deniedSymlink.readTarget = join(first, 'rules', 'a.rules')
  expect(sync(first)).toBe(false)
  expect(readCodexSettingsBaseline(runtime)?.resourceSourceHomeKey).toBe(codexHomeStateKey(first))
  await expect(
    assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: first })
  ).rejects.toThrow('global instructions')
  deniedSymlink.readTarget = ''
  expect(sync(first)).toBe(true)
  expect(readFileSync(join(runtime, 'rules', '_orca-global-a.rules'), 'utf8')).toBe('restriction A')
})

it.skipIf(process.platform === 'win32').each(['cleaned', 'denied', 'replaced'])(
  'keeps failed directory publication recoverable without deleting concurrent targets: %s',
  async (cleanup) => {
    const target = join(runtime, 'plugins')
    mkdirSync(join(second, 'plugins'))
    writeFileSync(join(second, 'plugins', 'plugin'), 'B')
    expect(sync(first)).toBe(true)
    deniedSymlink.target = target
    deniedSymlink.renameTarget = target
    deniedSymlink.cleanupFails = cleanup === 'denied'
    deniedSymlink.replaceReservation = cleanup === 'replaced'
    expect(sync(second)).toBe(false)
    expect(readCodexSettingsBaseline(runtime)?.resourceReconciliationPending).toBe(true)
    if (cleanup === 'cleaned') {
      expect(readdirSync(runtime)).not.toContain('plugins')
    } else {
      expect(readFileSync(markerPath('plugins'), 'utf8')).toContain('copyId')
      if (cleanup === 'replaced') {
        expect(readFileSync(join(target, 'private'), 'utf8')).toBe('mine')
      }
      expect(sync(first)).toBe(false)
      await expect(
        assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: first })
      ).rejects.toThrow('global instructions')
      rmSync(target, { recursive: true })
    }
    deniedSymlink.renameTarget = ''
    expect(sync(second)).toBe(true)
    expect(readFileSync(join(target, 'plugin'), 'utf8')).toBe('B')
  }
)

it('keeps corrupt copy ownership pending rather than acknowledging it as private', () => {
  seedInstructionCopy(true)
  writeFileSync(markerPath(), '{"sourcePath":')
  expect(sync(second)).toBe(false)
  expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('instructions A')
  expect(readCodexSettingsBaseline(runtime)?.resourceReconciliationPending).toBe(true)
})

it('recovers an interrupted same-home refresh without discarding a private directory copy', async () => {
  const target = join(runtime, 'plugins')
  deniedSymlink.target = target
  mkdirSync(join(first, 'plugins'))
  writeFileSync(join(first, 'plugins', 'plugin'), 'A')
  expect(sync(first)).toBe(true)
  writeFileSync(join(target, 'plugin'), 'private')
  expect(
    snapshotCodexRuntimeSettingsBaseline(runtime, {
      systemHomePath: first,
      existingBaseline: readCodexSettingsBaseline(runtime)!,
      reconcileResources: () => {
        throw new Error('Refresh interrupted before acknowledgment')
      }
    })
  ).toBe(false)
  await expect(
    assertCodexLaunchSource({ runtimeHomePath: runtime, systemHomePath: first })
  ).resolves.toBeUndefined()
  expect(sync(first)).toBe(true)
  expect(readFileSync(join(target, 'plugin'), 'utf8')).toBe('private')
})

it.skipIf(process.platform === 'win32')(
  'keeps legacy instruction ownership pending when the original source is a FIFO',
  async () => {
    seedInstructionCopy(false)
    const source = join(first, 'AGENTS.md')
    rmSync(source)
    execFileSync('mkfifo', [source])
    const writer = spawnProcess({
      program: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(source)}, 'instructions A')`],
      stdio: 'ignore'
    })
    const closed = new Promise((resolve) => writer.once('close', resolve))
    try {
      expect(sync(second)).toBe(false)
      expect(readFileSync(join(runtime, 'AGENTS.md'), 'utf8')).toBe('instructions A')
      expect(readCodexSettingsBaseline(runtime)?.resourceReconciliationPending).toBe(true)
    } finally {
      writer.kill()
      await closed
    }
  }
)
