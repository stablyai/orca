import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkAgentCliVersion, readAgentCliVersion } from './agent-cli-version-probe'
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

describe.runIf(process.platform === 'win32')('readAgentCliVersion 0xC0000017 diagnostic', () => {
  it('logs exit code and effective PATH length without logging PATH contents', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sentinel = 'ORCA_SECRET_PATH_SENTINEL_73610'
    const prefix = `C:\\${sentinel};C:\\Windows\\System32;`
    const longPath = `${prefix}${'a'.repeat(32_757 - prefix.length)}`
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (key.toLowerCase() !== 'path') {
        env[key] = value
      }
    }
    env.Path = longPath
    try {
      expect(
        await readAgentCliVersion({ program: process.execPath, cwd: process.cwd(), env })
      ).toEqual({
        version: null
      })
      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0]?.[0] ?? '')
      expect(message).toContain('3221225495')
      expect(message).toContain('0xC0000017')
      expect(message).toContain('effective PATH length=32757 chars')
      expect(message).not.toContain(sentinel)
    } finally {
      warn.mockRestore()
    }
  })
})
