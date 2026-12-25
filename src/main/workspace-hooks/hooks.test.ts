import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ChildProcess from 'node:child_process'

const spawnMock = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: spawnMock
}))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))
vi.mock('../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => ({
    HK: { CU: 1, LM: 2 },
    getRegistryKey: () => ({ OEMCP: { value: '936' } })
  })
}))

import { getSetupCommandSourceAsync, readHooksFileAsync, runHook } from './hooks'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { makeHookTestRepo } from './hooks-test-fixtures'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'

const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  spawnMock.mockReset()
})

// cmd /c reads only up to the first line break, so a multi-line script must reach cmd as a .cmd runner.
function captureWindowsRunner(exitCode: number): { path?: string; text: string } {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const runner: { path?: string; text: string } = { text: '' }
  spawnMock.mockImplementation((command: string) => {
    runner.path = /^"(.+\.cmd)"$/.exec(command)?.[1]
    runner.text = runner.path ? readFileSync(runner.path, 'utf-8') : ''
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: null
    })
    queueMicrotask(() => child.emit('close', exitCode, null))
    return child
  })
  return runner
}

function runArchiveHook(orcaYamlArchive: string, localArchive: string) {
  const repo = makeHookTestRepo({
    commandSourcePolicy: 'run-both',
    scripts: { setup: '', archive: localArchive }
  })
  const hooks = getEffectiveHooksFromConfig(
    repo,
    parseOrcaYaml(`scripts:\n  archive: |\n${orcaYamlArchive.replace(/^/gm, '    ')}\n`)
  )
  return runHook('archive', '/test/worktree', repo, undefined, undefined, {
    hooks: hooks ?? undefined
  })
}

describe('runHook on Windows', () => {
  it('runs every line of a multi-line run-both archive hook', async () => {
    const runner = captureWindowsRunner(0)

    await runArchiveHook('echo stop services\ndocker compose down', 'echo local cleanup')

    for (const line of ['echo stop services', 'docker compose down', 'echo local cleanup']) {
      expect(runner.text).toContain(line)
    }
  })

  it('reports a failing exit code and removes the runner', async () => {
    const runner = captureWindowsRunner(3)

    const result = await runArchiveHook('echo stop services\ndocker compose down', '')

    expect(result).toMatchObject({ success: false, exitCode: 3 })
    expect(runner.path).toMatch(/\.cmd$/)
    await vi.waitFor(() => expect(existsSync(runner.path ?? '')).toBe(false))
  })
})

function runHookWithOutput(
  platform: NodeJS.Platform,
  output: { stdout?: number[][]; stderr?: number[][] }
): Promise<{ success: boolean; output: string }> {
  Object.defineProperty(process, 'platform', { value: platform })
  spawnMock.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: null
    })
    queueMicrotask(() => {
      for (const chunk of output.stdout ?? []) {
        child.stdout.emit('data', Buffer.from(chunk))
      }
      for (const chunk of output.stderr ?? []) {
        child.stderr.emit('data', Buffer.from(chunk))
      }
      child.emit('close', 0, null)
    })
    return child
  })
  const repo = makeHookTestRepo({ scripts: { setup: '', archive: '' } })
  const hooks = parseOrcaYaml('scripts:\n  archive: cd\n')
  return runHook('archive', '/test/worktree', repo, undefined, undefined, {
    hooks: hooks ?? undefined
  })
}

const gbkProject = [...Buffer.from('d6d0cec4', 'hex')]

describe('runHook output on a Windows OEM code page', () => {
  it.each([
    {
      name: 'cmd.exe stdout in GBK',
      platform: 'win32' as const,
      stdout: [[0x43, 0x3a, 0x5c, ...gbkProject, 0x0d, 0x0a]],
      stderr: [],
      expected: 'C:\\中文'
    },
    {
      name: 'cmd.exe stderr in GBK',
      platform: 'win32' as const,
      stdout: [],
      stderr: [[...gbkProject, 0x0d, 0x0a]],
      expected: '中文'
    },
    {
      name: 'UTF-8 output as it is',
      platform: 'win32' as const,
      stdout: [[...Buffer.from('中文')]],
      stderr: [],
      expected: '中文'
    },
    {
      name: 'the same GBK bytes off Windows as UTF-8 text',
      platform: 'linux' as const,
      stdout: [gbkProject],
      stderr: [],
      expected: Buffer.from(gbkProject).toString('utf8')
    }
  ])('reads $name', async ({ platform, stdout, stderr, expected }) => {
    const result = await runHookWithOutput(platform, { stdout, stderr })

    expect(result).toEqual({ success: true, output: expected })
  })
})

describe('readHooksFileAsync', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeTempRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-hooks-async-'))
    tempDirs.push(dir)
    return dir
  }

  it('returns exists=false and hooks=null on ENOENT', async () => {
    const repoDir = makeTempRepo()

    await expect(readHooksFileAsync(repoDir)).resolves.toEqual({ exists: false, hooks: null })
  })

  it('identifies transient read failures so they can be retried sooner', async () => {
    const repoDir = makeTempRepo()
    // Directory at orca.yaml yields EISDIR, not ENOENT, on every platform.
    mkdirSync(join(repoDir, 'orca.yaml'))

    await expect(readHooksFileAsync(repoDir)).resolves.toEqual({
      exists: true,
      hooks: null,
      unreadable: true
    })
  })

  it('returns exists=true and parsed hooks for a valid orca.yaml', async () => {
    const repoDir = makeTempRepo()
    writeFileSync(join(repoDir, 'orca.yaml'), 'scripts:\n  setup: echo hi\n', 'utf-8')

    const result = await readHooksFileAsync(repoDir)
    expect(result.exists).toBe(true)
    expect(result.hooks?.scripts.setup).toBe('echo hi')

    const repo = { ...makeHookTestRepo(), path: repoDir }
    await expect(getSetupCommandSourceAsync(repo)).resolves.toEqual({
      source: 'yaml',
      command: 'echo hi'
    })
  })
})
