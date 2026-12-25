// Perf contracts for STA-27748 (#67579), STA-27812 (#67695), and STA-27908 (#67825):
// - PTY env assembly is synchronous with zero Codex desktop-app discovery I/O on all spawns.
// - Off-spawn fallback lookups serve TTL cache hits with zero re-statting and skip reg.exe on alias hits.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsCounts = vi.hoisted(() => ({
  stat: 0,
  access: 0,
  readdir: 0,
  readlink: 0
}))
const processCounts = vi.hoisted(() => ({
  runProcess: 0
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const countCalls = <F extends (...args: never[]) => unknown>(
    key: keyof typeof fsCounts,
    fn: F
  ): F =>
    new Proxy(fn, {
      apply(target, thisArg, argArray) {
        fsCounts[key] += 1
        return Reflect.apply(target, thisArg, argArray)
      }
    })
  const wrapped = {
    ...actual,
    stat: countCalls('stat', actual.stat),
    access: countCalls('access', actual.access),
    readdir: countCalls('readdir', actual.readdir),
    readlink: countCalls('readlink', actual.readlink)
  }
  return { ...wrapped, default: wrapped }
})

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    runProcess: new Proxy(actual.runProcess, {
      apply(target, thisArg, argArray) {
        processCounts.runProcess += 1
        return Reflect.apply(target, thisArg, argArray)
      }
    })
  }
})

import * as codexAppLauncher from '../../shared/shell/command-resolution/codex-app-launcher'
import { buildPtyHostEnv } from '../ipc/pty/host-env/assembly'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-fallback-perf-'))
  tempDirs.push(dir)
  return dir
}

function writeExecutable(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
}

function resetFsCounts(): void {
  fsCounts.stat = 0
  fsCounts.access = 0
  fsCounts.readdir = 0
  fsCounts.readlink = 0
  processCounts.runProcess = 0
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetFsCounts()
  codexAppLauncher.resetCodexAppDiscoveryCachesForTests()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function flushAsyncWork(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

describe('Codex desktop-app terminal-spawn perf contract (STA-27748 / STA-27812 / STA-27908)', () => {
  it.skipIf(process.platform === 'win32')(
    'performs zero FS, PATH, registry, or reg.exe I/O on cold, burst, repeat, and >30s-expired Codex launches (STA-27812 / STA-27908)',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(50_000)

      const home = makeTempDir()
      const userDataPath = join(home, 'user-data')
      const pathDirs = Array.from({ length: 20 }, (_, i) => {
        const dir = join(home, `bin-${String(i + 1).padStart(2, '0')}`)
        mkdirSync(dir, { recursive: true })
        return dir
      })
      writeExecutable(join(pathDirs[19], 'codex'))
      writeExecutable(join(pathDirs[19], 'codex.exe'))
      const macPath = pathDirs.join(':')
      const winPath = pathDirs.join(';')
      const baseOpts = {
        isPackaged: false,
        userDataPath,
        selectedCodexHomePath: null,
        agentStatusHooksEnabled: false,
        launchAgent: 'codex' as const,
        launchCommand: 'codex'
      }

      // macOS: burst of cold Codex launches, 10 repeats across varying PATHs, and a launch after
      // >30s TTL expiry all perform zero FS/PATH I/O.
      const macPlatformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      try {
        resetFsCounts()
        for (let i = 0; i < 4; i += 1) {
          buildPtyHostEnv(`pty-mac-cold-${i}`, { HOME: home, PATH: macPath }, baseOpts)
        }
        for (let i = 0; i < 10; i += 1) {
          vi.setSystemTime(50_000 + (i + 1) * 1_000)
          const env: Record<string, string> = {
            HOME: home,
            PATH: `${join(home, `worktree-${i}/.venv/bin`)}:${macPath}`
          }
          buildPtyHostEnv(`pty-mac-repeat-${i}`, env, baseOpts)
          expect(env.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
        }
        vi.setSystemTime(90_000)
        const macExpiredEnv: Record<string, string> = { HOME: home, PATH: macPath }
        buildPtyHostEnv('pty-mac-expired', macExpiredEnv, baseOpts)
        expect(macExpiredEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
        await flushAsyncWork()
        expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
        expect(processCounts.runProcess).toBe(0)
      } finally {
        macPlatformSpy.mockRestore()
      }

      // Windows: burst of cold Codex launches, 10 repeats across varying PATHs, and a launch after
      // >30s TTL expiry all perform zero FS, native registry, or reg.exe I/O (with or without a
      // native registry reader).
      let registryReads = 0
      const winPlatformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      codexAppLauncher.provideWindowsCodexAppRegistryReader({
        readHkcuKey: () => {
          registryReads += 1
          return null
        }
      })
      try {
        vi.setSystemTime(100_000)
        resetFsCounts()
        for (let i = 0; i < 4; i += 1) {
          buildPtyHostEnv(`pty-win-cold-${i}`, { USERPROFILE: home, PATH: winPath }, baseOpts)
        }
        for (let i = 0; i < 10; i += 1) {
          vi.setSystemTime(100_000 + (i + 1) * 1_000)
          const env: Record<string, string> = {
            USERPROFILE: home,
            PATH: `${join(home, `worktree-${i}\\.venv\\Scripts`)};${winPath}`
          }
          buildPtyHostEnv(`pty-win-repeat-${i}`, env, baseOpts)
          expect(env.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
        }
        vi.setSystemTime(140_000)
        codexAppLauncher.provideWindowsCodexAppRegistryReader(null)
        const winExpiredEnv: Record<string, string> = { USERPROFILE: home, PATH: winPath }
        buildPtyHostEnv('pty-win-expired', winExpiredEnv, baseOpts)
        expect(winExpiredEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
        await flushAsyncWork()
        expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
        expect(registryReads).toBe(0)
        expect(processCounts.runProcess).toBe(0)
      } finally {
        winPlatformSpy.mockRestore()
        codexAppLauncher.provideWindowsCodexAppRegistryReader(null)
      }
    }
  )
})
