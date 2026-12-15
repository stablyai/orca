// Perf contracts for STA-27748 (#67579), STA-27812 (#67695), and STA-27908 (#67825):
// - PTY env assembly is synchronous with zero Codex desktop-app discovery I/O on all spawns.
// - Off-spawn fallback lookups serve TTL cache hits with zero re-statting and skip reg.exe on alias hits.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { readWindowsCodexAppBinDirectoriesAsync } from '../../shared/shell/command-resolution/windows-codex-app-dirs'
import { runCliFsReadsAsync } from '../../shared/shell/command-resolution/cli-fs-reads'
import { buildPtyHostEnv } from '../ipc/pty/host-env/assembly'
import { appendAgentFallbackDirsToChildPath } from './managed-agent-cli-registry'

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

const hasSystemMacOsCodexApp = (): boolean =>
  [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex'
  ].some((candidate) => existsSync(candidate))

describe('Codex desktop-app terminal-spawn perf contract (STA-27748 / STA-27812 / STA-27908)', () => {
  it('performs zero Codex desktop-app discovery I/O on ordinary macOS and Windows terminals', async () => {
    const home = makeTempDir()
    const bundledMac = join(home, 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex')
    writeExecutable(bundledMac)

    resetFsCounts()

    const macEnv: Record<string, string> = { HOME: home, PATH: join(home, 'empty-bin') }
    appendAgentFallbackDirsToChildPath(macEnv, 'darwin', { includeCodexAppFallback: true })
    expect(macEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

    const winEnv: Record<string, string> = {
      USERPROFILE: home,
      PATH: 'C:\\Windows\\System32'
    }
    appendAgentFallbackDirsToChildPath(winEnv, 'win32', { includeCodexAppFallback: true })
    expect(winEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

    await flushAsyncWork()
    expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
    expect(processCounts.runProcess).toBe(0)
  })

  it.skipIf(process.platform === 'win32')(
    'performs zero I/O in buildPtyHostEnv on cold and TTL-expired Codex launches while appending warmed fallbacks synchronously (STA-27908)',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(50_000)
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const home = makeTempDir()
      const userDataPath = join(home, 'user-data')
      const emptyPath = join(home, 'empty-bin')
      const pathBin = join(home, 'user-bin')
      writeExecutable(join(pathBin, 'codex'))
      const bundledMac = join(
        home,
        'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
      )
      writeExecutable(bundledMac)

      const baseOpts = {
        isPackaged: false,
        userDataPath,
        selectedCodexHomePath: null,
        agentStatusHooksEnabled: false
      }

      // Plain shell, non-Codex agent, WSL Codex, and cold non-WSL Codex launches must stay
      // synchronous and perform zero desktop-app discovery I/O on the PTY spawn hot path.
      resetFsCounts()
      const plainEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      expect(buildPtyHostEnv('pty-plain', plainEnv, baseOpts)).toBe(plainEnv)
      expect(plainEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

      const claudeEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      buildPtyHostEnv('pty-claude', claudeEnv, {
        ...baseOpts,
        launchAgent: 'claude',
        launchCommand: 'claude'
      })
      expect(claudeEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

      const wslCodexEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      buildPtyHostEnv('pty-wsl-codex', wslCodexEnv, {
        ...baseOpts,
        isWsl: true,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(wslCodexEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

      const coldCodexEnv: Record<string, string> = { HOME: home, PATH: pathBin }
      expect(
        buildPtyHostEnv('pty-cold-codex', coldCodexEnv, {
          ...baseOpts,
          launchAgent: 'codex',
          launchCommand: 'codex'
        })
      ).toBe(coldCodexEnv)
      expect(coldCodexEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
      await flushAsyncWork()
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
      expect(processCounts.runProcess).toBe(0)

      // Off-spawn fallback discovery warms the in-memory desktop-app cache hermetically.
      expect(
        await runCliFsReadsAsync(
          codexAppLauncher.firstCodexAppFallback('codex', 'darwin', home, ['codex'])
        )
      ).toBe(bundledMac)

      // Once warmed, Codex launches and plain shells synchronously append the fallback dir last on
      // PATH (so standalone `codex` still wins) with zero I/O, even after TTL expiry; WSL skips it.
      resetFsCounts()
      const warmedCodexEnv: Record<string, string> = { HOME: home, PATH: pathBin }
      buildPtyHostEnv('pty-warmed-codex', warmedCodexEnv, {
        ...baseOpts,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(warmedCodexEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))
      const codexPathParts = warmedCodexEnv.PATH.split(':')
      expect(codexPathParts.indexOf(pathBin)).toBeLessThan(
        codexPathParts.indexOf(dirname(bundledMac))
      )

      const warmedPlainEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      buildPtyHostEnv('pty-warmed-plain', warmedPlainEnv, baseOpts)
      expect(warmedPlainEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))

      const warmedWslEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      buildPtyHostEnv('pty-warmed-wsl', warmedWslEnv, {
        ...baseOpts,
        isWsl: true,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(warmedWslEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

      // Past the 30s TTL: Codex launches still append the last-known fallback dir with zero I/O.
      vi.setSystemTime(90_000)
      const staleCodexEnv: Record<string, string> = { HOME: home, PATH: pathBin }
      buildPtyHostEnv('pty-stale-codex', staleCodexEnv, {
        ...baseOpts,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(staleCodexEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))
      await flushAsyncWork()
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
      expect(processCounts.runProcess).toBe(0)
    }
  )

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

  it.skipIf(process.platform === 'win32')(
    'skips reg.exe for Windows MSIX families already resolved via WindowsApps alias (STA-27812)',
    async () => {
      const chatGptHome = makeTempDir()
      const chatGptPkg = join(
        chatGptHome,
        'WindowsApps/OpenAI.ChatGPT-Desktop_26.1.0.0_x64__2p2nqsd0c76g0'
      )
      writeExecutable(join(chatGptPkg, 'app/ChatGPT.exe'))
      const chatGptAlias = join(
        chatGptHome,
        'Local/Microsoft/WindowsApps/OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0/ChatGPT.exe'
      )
      mkdirSync(dirname(chatGptAlias), { recursive: true })
      symlinkSync(join(chatGptPkg, 'app/ChatGPT.exe'), chatGptAlias)
      let regQueryCalls = 0
      const resolvedDirs = await readWindowsCodexAppBinDirectoriesAsync(chatGptHome, {
        env: { LOCALAPPDATA: join(chatGptHome, 'Local'), ProgramFiles: join(chatGptHome, 'PF') },
        registryReader: {
          readHkcuKey: (subkey) =>
            subkey.endsWith('Families\\OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0') ? {} : null
        },
        regQuery: async () => {
          regQueryCalls += 1
          return { code: 1, stdout: '' }
        }
      })
      expect(resolvedDirs).toEqual([
        join(chatGptPkg, 'app/resources'),
        join(chatGptPkg, 'app/resources/codex-cli/bin')
      ])
      expect(regQueryCalls).toBe(0)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'serves positive TTL cache hits with zero stat/access revalidation',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(50_000)

      const home = makeTempDir()
      const bundledMac = join(
        home,
        'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
      )
      writeExecutable(bundledMac)

      resetFsCounts()
      expect(
        await runCliFsReadsAsync(
          codexAppLauncher.firstCodexAppFallback('codex', 'darwin', home, ['codex'])
        )
      ).toBe(bundledMac)
      expect(codexAppLauncher.peekCachedCodexAppBinDirectory('darwin', home)).toBe(
        dirname(bundledMac)
      )
      expect(fsCounts).toEqual({ stat: 1, access: 1, readdir: 0, readlink: 0 })

      // Repeated calls within the 30s TTL must perform zero filesystem revalidation.
      resetFsCounts()
      for (let i = 0; i < 10; i += 1) {
        vi.setSystemTime(50_000 + (i + 1) * 1_000)
        expect(
          await runCliFsReadsAsync(
            codexAppLauncher.firstCodexAppFallback('codex', 'darwin', home, ['codex'])
          )
        ).toBe(bundledMac)
        expect(codexAppLauncher.peekCachedCodexAppBinDirectory('darwin', home)).toBe(
          dirname(bundledMac)
        )
      }
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
    }
  )

  it.skipIf(process.platform === 'win32' || hasSystemMacOsCodexApp())(
    'serves negative fallback misses from TTL cache with zero desktop-app stats',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(50_000)

      const emptyHome = makeTempDir()
      resetFsCounts()
      expect(
        await runCliFsReadsAsync(
          codexAppLauncher.firstCodexAppFallback('codex', 'darwin', emptyHome, ['codex'])
        )
      ).toBeNull()
      expect(fsCounts).toEqual({ stat: 8, access: 0, readdir: 0, readlink: 0 })

      resetFsCounts()
      for (let i = 0; i < 5; i += 1) {
        vi.setSystemTime(50_000 + (i + 1) * 1_000)
        expect(
          await runCliFsReadsAsync(
            codexAppLauncher.firstCodexAppFallback('codex', 'darwin', emptyHome, ['codex'])
          )
        ).toBeNull()
      }
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
    }
  )
})
