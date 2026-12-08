import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkAgentCliVersion, readAgentCliVersion } from './agent-cli-version-probe'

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
