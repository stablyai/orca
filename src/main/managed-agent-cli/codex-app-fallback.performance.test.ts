// Perf contract for STA-27748 (regression from #67579): opening an ordinary local terminal on
// macOS or Windows must trigger zero awaited Codex desktop-app discovery I/O, launching Codex with
// `codex` already on PATH must skip desktop-app probing, and TTL cache hits (including fallback
// lookups from background hook reconciliation) must not re-stat per call.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsCounts = vi.hoisted(() => ({
  stat: 0,
  access: 0,
  readdir: 0,
  readlink: 0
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

import * as codexAppLauncher from '../../shared/shell/command-resolution/codex-app-launcher'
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

describe('Codex desktop-app terminal-spawn perf contract (STA-27748 / #67579)', () => {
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
    'gates buildPtyHostEnv discovery strictly to non-WSL Codex launches missing codex on PATH',
    async () => {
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

      // Codex launch when `codex` is already on PATH must skip desktop-app discovery.
      const pathBin = join(home, 'user-bin')
      writeExecutable(join(pathBin, 'codex'))
      const codexOnPathEnv: Record<string, string> = { HOME: home, PATH: pathBin }
      await buildPtyHostEnv('pty-codex-on-path', codexOnPathEnv, {
        ...baseOpts,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(codexOnPathEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
      expect(findSpy).toHaveBeenCalledTimes(0)

      // Direct PATH-hit check stops at the PATH binary with zero desktop-app probes.
      resetFsCounts()
      const directCodexEnv: Record<string, string> = { HOME: home, PATH: pathBin }
      await appendAgentFallbackDirsToChildPath(directCodexEnv, 'darwin', {
        includeCodexAppFallback: true,
        discoverCodexAppFallback: true
      })
      expect(directCodexEnv.ORCA_MANAGED_AGENT_PATH).toBeUndefined()
      expect(findSpy).toHaveBeenCalledTimes(0)
      expect(fsCounts).toEqual({ stat: 1, access: 1, readdir: 0, readlink: 0 })

      // Codex launch with PATH miss discovers the bundled CLI once and warms the cache.
      const codexMissEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      await buildPtyHostEnv('pty-codex-miss', codexMissEnv, {
        ...baseOpts,
        launchAgent: 'codex',
        launchCommand: 'codex'
      })
      expect(codexMissEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))
      expect(findSpy).toHaveBeenCalledTimes(1)

      // Once cached, subsequent plain shells inherit the fallback synchronously with zero I/O.
      resetFsCounts()
      const warmedPlainEnv: Record<string, string> = { HOME: home, PATH: emptyPath }
      await buildPtyHostEnv('pty-plain-warmed', warmedPlainEnv, baseOpts)
      expect(warmedPlainEnv.ORCA_MANAGED_AGENT_PATH).toBe(dirname(bundledMac))
      expect(findSpy).toHaveBeenCalledTimes(1)
      expect(fsCounts).toEqual({ stat: 0, access: 0, readdir: 0, readlink: 0 })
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
