import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkAgentCliVersion,
  clearAgentCliVersionCache,
  readAgentCliVersion
} from './agent-cli-version-probe'
import { parseCliVersion } from '../../../shared/app-lifecycle/identity/app-version'
import { OPENCODE_MINIMUM_VERSIONS } from '../../acp/launch/acp-minimum-versions'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'

// Root and Windows ignore POSIX mode bits.
const modeBitsEnforced = process.platform !== 'win32' && process.getuid?.() !== 0

describe.runIf(modeBitsEnforced)('checkAgentCliVersion in a denied folder', () => {
  let root: string

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    root = await mkdtemp(join(tmpdir(), 'orca-cli-version-'))
    await mkdir(join(root, 'locked'), 0o000)
    await mkdir(join(root, 'unlistable'), 0o311)
    await writeFile(join(root, 'not-executable'), '#!/bin/sh\necho 1.0.0\n', { mode: 0o644 })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(['locked', 'unlistable'].map((name) => chmod(join(root, name), 0o755)))
    await rm(root, { recursive: true, force: true })
  })

  it('blames the folder only when the probe cannot enter it', async () => {
    const program = process.execPath
    expect(await checkAgentCliVersion({ program, cwd: join(root, 'locked') }, [])).toEqual({
      status: 'cwdAccessDenied',
      version: null
    })
    // Entering needs search permission alone, so here the non-executable agent is at fault.
    const unlistable = join(root, 'unlistable')
    expect(
      await checkAgentCliVersion({ program: join(root, 'not-executable'), cwd: unlistable }, [])
    ).toEqual({
      status: 'missing',
      version: null
    })
  })
})

describe.runIf(process.platform !== 'win32')('readAgentCliVersion for an agent off PATH', () => {
  let root: string
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    root = await mkdtemp(join(tmpdir(), 'orca-cli-path-'))
    await writeFile(join(root, 'fake-agent'), '#!/bin/sh\necho fake-agent 1.2.3\n', { mode: 0o755 })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('reports a bare name missing from PATH as missing, with no warning', async () => {
    const env = { ...process.env, PATH: join(root, 'empty') }
    expect(await readAgentCliVersion({ program: 'fake-agent', cwd: root, env })).toEqual({
      version: null,
      started: false
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it('still reads a bare name on PATH', async () => {
    const env = { ...process.env, PATH: root }
    expect(await readAgentCliVersion({ program: 'fake-agent', cwd: root, env })).toEqual({
      version: '1.2.3'
    })
  })

  it('reads a bare name on a relative PATH entry under the launch cwd', async () => {
    await mkdir(join(root, 'bin'))
    await writeFile(join(root, 'bin', 'local-agent'), '#!/bin/sh\necho local-agent 2.0.0\n', {
      mode: 0o755
    })
    const env = { ...process.env, PATH: 'bin' }
    expect(await readAgentCliVersion({ program: 'local-agent', cwd: root, env })).toEqual({
      version: '2.0.0'
    })
  })

  it('reads a bare name in the launch cwd through an empty PATH entry', async () => {
    const env = { ...process.env, PATH: `${join(root, 'empty')}:` }
    expect(await readAgentCliVersion({ program: 'fake-agent', cwd: root, env })).toEqual({
      version: '1.2.3'
    })
  })

  it('still warns when an explicit path does not start', async () => {
    const program = join(root, 'gone')
    expect(await readAgentCliVersion({ program, cwd: root })).toEqual({
      version: null,
      started: false
    })
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`${program} --version: did not start`)
    )
  })
})

describe('checkAgentCliVersion release-line policies', () => {
  it('enforces Cursor unified 2.x+ and legacy calendar floors independently', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const probe = (
        rawOutput: string,
        minimumVersions = CURSOR_LAUNCH_SPEC.minimumVersions ?? []
      ) =>
        checkAgentCliVersion({ program: 'cursor-agent' }, minimumVersions, async () => ({
          version: parseCliVersion(rawOutput)
        }))

      expect(await probe('2025.12.31-abc123')).toEqual({
        status: 'tooOld',
        version: '2025.12.31-abc123',
        minimumVersion: '2026.10.21'
      })
      expect(await probe('2026.10.20-abc123')).toEqual({
        status: 'tooOld',
        version: '2026.10.20-abc123',
        minimumVersion: '2026.10.21'
      })
      expect(await probe('grok 0.1.7567 (abc123) [unified]')).toEqual({
        status: 'tooOld',
        version: '0.1.7567',
        minimumVersion: '2026.10.21'
      })
      expect(await probe('grok 2.0.12 (abc123, public 1.0.103) [unified]')).toEqual({
        status: 'tooOld',
        version: '2.0.12',
        minimumVersion: '2.0.13'
      })
      expect(await probe('grok 2.0.13 (c886b8920efa, public 1.0.104) [unified]')).toEqual({
        status: 'ready',
        version: '2.0.13'
      })
      expect(await probe('grok 2.0.15 (f5c6f2a85b5a, public 1.0.106) [unified]')).toEqual({
        status: 'ready',
        version: '2.0.15'
      })
      expect(await probe('grok 3.0.0 (abc123) [unified]')).toEqual({
        status: 'ready',
        version: '3.0.0'
      })
      expect(await probe('2026.10.22-27dcf5f')).toEqual({
        status: 'ready',
        version: '2026.10.22-27dcf5f'
      })

      for (const [version, status] of [
        ['1.18.30', 'tooOld'],
        ['1.18.31', 'ready'],
        ['2.0.13', 'tooOld'],
        ['2.0.14', 'ready'],
        ['3.0.0', 'ready']
      ]) {
        expect(await probe(version, OPENCODE_MINIMUM_VERSIONS)).toMatchObject({ status })
      }
    } finally {
      warn.mockRestore()
      info.mockRestore()
    }
  })
})

describe.runIf(modeBitsEnforced)('readAgentCliVersion stat-keyed cache', () => {
  let root: string

  beforeEach(async () => {
    clearAgentCliVersionCache()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    root = await mkdtemp(join(tmpdir(), 'orca-cli-version-cache-'))
  })

  afterEach(async () => {
    clearAgentCliVersionCache()
    vi.restoreAllMocks()
    await chmod(join(root, 'locked'), 0o755).catch(() => {})
    await rm(root, { recursive: true, force: true })
  })

  it('reuses cached version for an unchanged binary, invalidates on file edit/clear/revision, and preserves cwdAccessDenied', async () => {
    const counterFile = join(root, 'runs.txt')
    const bin = join(root, 'counting-agent')
    await writeFile(bin, `#!/bin/sh\necho x >> "${counterFile}"\necho counting-agent 1.2.3\n`, {
      mode: 0o755
    })
    const env = { ...process.env, PATH: root }

    expect(await readAgentCliVersion({ program: bin, cwd: root, env, useCache: true })).toEqual({
      version: '1.2.3'
    })
    expect(await readAgentCliVersion({ program: bin, cwd: root, env, useCache: true })).toEqual({
      version: '1.2.3'
    })
    expect((await readFile(counterFile, 'utf8')).trim().split('\n')).toHaveLength(1)

    // Locked cwd must still report cwdAccessDenied instead of returning the cached version.
    const locked = join(root, 'locked')
    await mkdir(locked, 0o000)
    expect(await readAgentCliVersion({ program: bin, cwd: locked, env, useCache: true })).toEqual({
      version: null,
      started: false,
      cwdAccessDenied: true
    })

    // Changing cacheRevision re-probes.
    expect(
      await readAgentCliVersion({ program: bin, cwd: root, env, useCache: true, cacheRevision: 2 })
    ).toEqual({ version: '1.2.3' })
    expect((await readFile(counterFile, 'utf8')).trim().split('\n')).toHaveLength(2)

    // Updating the binary on disk invalidates the stat key and reads the new version.
    await writeFile(bin, `#!/bin/sh\necho x >> "${counterFile}"\necho counting-agent 2.0.0\n`, {
      mode: 0o755
    })
    const updatedAt = new Date('2030-01-01T00:00:00.000Z')
    await utimes(bin, updatedAt, updatedAt)
    expect(
      await readAgentCliVersion({ program: bin, cwd: root, env, useCache: true, cacheRevision: 2 })
    ).toEqual({ version: '2.0.0' })
    expect((await readFile(counterFile, 'utf8')).trim().split('\n')).toHaveLength(3)

    // Explicit clearAgentCliVersionCache forces a fresh spawn.
    clearAgentCliVersionCache()
    expect(
      await readAgentCliVersion({ program: bin, cwd: root, env, useCache: true, cacheRevision: 2 })
    ).toEqual({ version: '2.0.0' })
    expect((await readFile(counterFile, 'utf8')).trim().split('\n')).toHaveLength(4)
  })
})
