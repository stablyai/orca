// Perf contracts for STA-27748 (regression from #67579) and STA-27812 (regression from #67695):
// - Opening an ordinary local terminal on macOS or Windows triggers zero awaited Codex desktop-app
//   discovery I/O.
// - Codex launches on macOS and Windows with `codex` deep in PATH never walk PATH file by file,
//   share one bounded probe across parallel cold launches, perform zero I/O on repeat launches
//   within the TTL (even across differing child PATHs), and skip `reg.exe` when MSIX families are
//   absent or already resolved via alias.
// - TTL cache hits (including fallback lookups from background hook reconciliation) do not re-stat.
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

const hasSystemMacOsCodexApp = (): boolean =>
  [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex'
  ].some((candidate) => existsSync(candidate))

describe('Codex desktop-app terminal-spawn perf contract (STA-27748 / STA-27812)', () => {
  it('performs zero Codex desktop-app discovery I/O on ordinary macOS and Windows terminals', async () => {
    const home = makeTempDir()
    const bundledMac = join(home, 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex')
    writeExecutable(bundledMac)

    const findSpy = vi.spyOn(codexAppLauncher, 'findCodexAppBinDirectory')
    resetFsCounts()

    const macEnv: Record<string, string> = { HOME: home, PATH: join(home, 'empty-bin') }
    await appendAgentFallbackDirsToChildPath(macEnv, 'darwin', { includeCodexAppFallback: true })
    expect(macEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

    const winEnv: Record<string, string> = {
      USERPROFILE: home,
      PATH: 'C:\\Windows\\System32'
    }
    await appendAgentFallbackDirsToChildPath(winEnv, 'win32', { includeCodexAppFallback: true })
    expect(winEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

    expect(findSpy).toHaveBeenCalledTimes(0)
    expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
  })

  it.skipIf(process.platform === 'win32')(
    'gates buildPtyHostEnv discovery strictly to non-WSL Codex launches and preserves PATH precedence',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(50_000)
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const home = makeTempDir()
      const userDataPath = join(home, 'user-data')
      const emptyPath = join(home, 'empty-bin')
      const bundledMac = join(
        home,
        'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
      )
      writeExecutable(bundledMac)

      const findSpy = vi.spyOn(codexAppLauncher, 'findCodexAppBinDirectory')
      const baseOpts = {
        isPackaged: false,
        userDataPath,
        selectedCodexHomePath: null,
        agentStatusHooksEnabled: false
      }

      // Plain shell and non-Codex agent spawns must never invoke desktop-app discovery.
      resetFsCounts()
      const plainEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      await buildPtyHostEnv('pty-plain', plainEnv, baseOpts)
      expect(plainEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()

      const claudeEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      await buildPtyHostEnv('pty-claude', claudeEnv, {
        ...baseOpts,
        launchAgent: 'claude',
        launchCommand: 'claude'
      })
      expect(claudeEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
      expect(findSpy).toHaveBeenCalledTimes(0)
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })

      // WSL Codex launches must never touch host desktop-app discovery.
      resetFsCounts()
      const wslCodexEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      await buildPtyHostEnv('pty-wsl-codex', wslCodexEnv, {
        ...baseOpts,
        isWsl: true,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(wslCodexEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
      expect(findSpy).toHaveBeenCalledTimes(0)
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })

      // Codex launch discovers the bundled CLI once without walking PATH, appending fallback last
      // so any standalone `codex` earlier on PATH still wins.
      const pathBin = join(home, 'user-bin')
      writeExecutable(join(pathBin, 'codex'))
      resetFsCounts()
      const codexOnPathEnv: Record<string, string> = { HOME: home, PATH: pathBin }
      await buildPtyHostEnv('pty-codex-on-path', codexOnPathEnv, {
        ...baseOpts,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(codexOnPathEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))
      const codexPathParts = codexOnPathEnv.PATH.split(':')
      expect(codexPathParts.indexOf(pathBin)).toBeLessThan(
        codexPathParts.indexOf(dirname(bundledMac))
      )
      expect(findSpy).toHaveBeenCalledTimes(1)
      expect(fsCounts).toEqual({ stat: 1, access: 1, readdir: 0, readlink: 0 })

      // Subsequent Codex launch hits the fresh TTL cache with zero I/O even when PATH differs.
      resetFsCounts()
      const codexCachedEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      await buildPtyHostEnv('pty-codex-cached', codexCachedEnv, {
        ...baseOpts,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(codexCachedEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))
      expect(findSpy).toHaveBeenCalledTimes(1)
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })

      // Once cached, subsequent plain shells inherit the fallback synchronously with zero I/O.
      resetFsCounts()
      const warmedPlainEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      await buildPtyHostEnv('pty-plain-warmed', warmedPlainEnv, baseOpts)
      expect(warmedPlainEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))
      expect(findSpy).toHaveBeenCalledTimes(1)
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
    }
  )

  it.skipIf(process.platform === 'win32' || hasSystemMacOsCodexApp())(
    'never walks PATH on repeated or parallel Codex launches when codex is deep in PATH (STA-27812)',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(50_000)

      const home = makeTempDir()
      const pathDirs = Array.from({ length: 20 }, (_, i) => {
        const dir = join(home, `bin-${String(i + 1).padStart(2, '0')}`)
        mkdirSync(dir, { recursive: true })
        return dir
      })
      writeExecutable(join(pathDirs[19], 'codex'))
      writeExecutable(join(pathDirs[19], 'codex.exe'))
      const macPath = pathDirs.join(':')
      const winPath = pathDirs.join(';')

      // macOS: 4 parallel cold Codex launches share one bounded desktop-app check (8 stats total,
      // never a 20-entry PATH walk × 4), and 10 repeat launches (including varying PATHs) do 0 I/O.
      resetFsCounts()
      await Promise.all(
        Array.from({ length: 4 }, () =>
          appendAgentFallbackDirsToChildPath({ HOME: home, PATH: macPath }, 'darwin', {
            includeCodexAppFallback: true,
            discoverCodexAppFallback: true
          })
        )
      )
      expect(fsCounts).toEqual({ stat: 8, access: 0, readdir: 0, readlink: 0 })

      resetFsCounts()
      for (let i = 0; i < 10; i += 1) {
        vi.setSystemTime(50_000 + (i + 1) * 1_000)
        const env: Record<string, string> = {
          HOME: home,
          PATH: `${join(home, `worktree-${i}/.venv/bin`)}:${macPath}`
        }
        await appendAgentFallbackDirsToChildPath(env, 'darwin', {
          includeCodexAppFallback: true,
          discoverCodexAppFallback: true
        })
        expect(env.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
      }
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })

      // Windows: with native registry reader reporting absent MSIX families, 4 parallel cold Codex
      // launches perform 0 stats, 0 reg.exe spawns, and 1 shared WindowsApps readdir (never
      // 78 stats × 4), and 10 repeat launches perform 0 I/O.
      const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      codexAppLauncher.provideWindowsCodexAppRegistryReader({ readHkcuKey: () => null })
      try {
        vi.setSystemTime(100_000)
        resetFsCounts()
        await Promise.all(
          Array.from({ length: 4 }, () =>
            appendAgentFallbackDirsToChildPath({ USERPROFILE: home, PATH: winPath }, 'win32', {
              includeCodexAppFallback: true,
              discoverCodexAppFallback: true
            })
          )
        )
        expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 1, readlink: 0 })
        expect(processCounts.runProcess).toBe(0)

        resetFsCounts()
        for (let i = 0; i < 10; i += 1) {
          vi.setSystemTime(100_000 + (i + 1) * 1_000)
          const env: Record<string, string> = {
            USERPROFILE: home,
            PATH: `${join(home, `worktree-${i}\\.venv\\Scripts`)};${winPath}`
          }
          await appendAgentFallbackDirsToChildPath(env, 'win32', {
            includeCodexAppFallback: true,
            discoverCodexAppFallback: true
          })
          expect(env.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
        }
        expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
        expect(processCounts.runProcess).toBe(0)
      } finally {
        platformSpy.mockRestore()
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
    'serves positive TTL cache hits with zero stat/access revalidation and shares one in-flight probe',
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

      // Concurrent cold callers must share a single probe.
      const [first, second, third] = await Promise.all([
        codexAppLauncher.findCodexAppBinDirectory('darwin', home),
        codexAppLauncher.findCodexAppBinDirectory('darwin', home),
        codexAppLauncher.findCodexAppBinDirectory('darwin', home)
      ])
      expect(first).toBe(dirname(bundledMac))
      expect(second).toBe(dirname(bundledMac))
      expect(third).toBe(dirname(bundledMac))
      expect(fsCounts).toEqual({ stat: 1, access: 1, readdir: 0, readlink: 0 })

      // Repeated calls within the 30s TTL must perform zero filesystem revalidation.
      resetFsCounts()
      for (let i = 0; i < 10; i += 1) {
        vi.setSystemTime(50_000 + (i + 1) * 1_000)
        expect(await codexAppLauncher.findCodexAppBinDirectory('darwin', home)).toBe(
          dirname(bundledMac)
        )
        expect(
          await runCliFsReadsAsync(
            codexAppLauncher.firstCodexAppFallback('codex', 'darwin', home, ['codex'])
          )
        ).toBe(bundledMac)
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
