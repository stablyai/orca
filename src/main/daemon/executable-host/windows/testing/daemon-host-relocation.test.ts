import {
  symlinkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'

// Pass-through spies: count synchronous reads on main, streamed hash reads, and async readFile calls.
const reads = vi.hoisted(
  (): { sync: string[]; streamed: string[]; async: string[]; failRename: boolean } => ({
    sync: [],
    streamed: [],
    async: [],
    failRename: false
  })
)
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>()
  const readFileSync = (...args: Parameters<typeof fs.readFileSync>) => {
    reads.sync.push(String(args[0]))
    return fs.readFileSync(...args)
  }
  const createReadStream = (...args: Parameters<typeof fs.createReadStream>) => {
    reads.streamed.push(String(args[0]))
    return fs.createReadStream(...args)
  }
  const spied = { readFileSync, createReadStream }
  return { ...fs, ...spied, default: { ...fs, ...spied } }
})
vi.mock('node:fs/promises', async (original) => {
  const fsp = await original<typeof FsPromises>()
  const readFile = (...args: Parameters<typeof fsp.readFile>) => {
    reads.async.push(String(args[0]))
    return fsp.readFile(...args)
  }
  const rename = (...args: Parameters<typeof fsp.rename>) => {
    if (reads.failRename) {
      return Promise.reject(
        Object.assign(new Error('injected publish rename failure'), { code: 'EIO' })
      )
    }
    return fsp.rename(...args)
  }
  const spied = { readFile, rename }
  return { ...fsp, ...spied, default: { ...fsp, ...spied } }
})

import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'

const hostApp = {
  isPackaged: true,
  userDataPath: '',
  appPath: '',
  version: '9.9.9'
}

function installHostApp(): void {
  setAppEnvironment({
    getPath: () => hostApp.userDataPath,
    getAppPath: () => hostApp.appPath,
    getVersion: () => hostApp.version,
    isPackaged: () => hostApp.isPackaged,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
}
import { createHash } from 'node:crypto'
import { buildInstallFixture } from './daemon-host-relocation.test-fixture'
import {
  buildDaemonHostManifest,
  executeManifest,
  WINDOWS_POWER_REQUIRED
} from '../daemon-host-manifest'
import { inventoryRootsAsync } from '../daemon-host-inventory-roots'
import { removeDaemonHostTree } from '../daemon-host-tree-walk'
import { collectPinnedDaemonVersions } from '../daemon-host-pinned-versions'
import { getDaemonHostRootDir } from '../daemon-host-relocation'
import { pruneOldDaemonHosts } from '../daemon-host-prune'

let tempDir: string
let installDir: string
let userDataDir: string
let localAppDataDir: string
const originalPlatform = process.platform
const originalExecPath = process.execPath
const originalResourcesPath = process.resourcesPath
const originalLocalAppData = process.env.LOCALAPPDATA

function setProcessProp(key: string, value: unknown): void {
  Object.defineProperty(process, key, { value, configurable: true, writable: true })
}

beforeEach(() => {
  tempDir = mkdtempSync(join(os.tmpdir(), 'daemon-host-relocation-'))
  installDir = join(tempDir, 'app')
  userDataDir = join(tempDir, 'userData')
  mkdirSync(userDataDir, { recursive: true })
  localAppDataDir = join(tempDir, 'localAppData')
  mkdirSync(localAppDataDir, { recursive: true })
  process.env.LOCALAPPDATA = localAppDataDir
  buildInstallFixture(installDir)
  hostApp.isPackaged = true
  hostApp.userDataPath = userDataDir
  hostApp.appPath = join(installDir, 'resources', 'app.asar')
  hostApp.version = '9.9.9'
  installHostApp()
  setProcessProp('platform', 'win32')
  setProcessProp('execPath', join(installDir, 'Orca.exe'))
  setProcessProp('resourcesPath', join(installDir, 'resources'))
})

afterEach(() => {
  vi.restoreAllMocks()
  setProcessProp('platform', originalPlatform)
  setProcessProp('execPath', originalExecPath)
  setProcessProp('resourcesPath', originalResourcesPath)
  if (originalLocalAppData === undefined) {
    delete process.env.LOCALAPPDATA
  } else {
    process.env.LOCALAPPDATA = originalLocalAppData
  }
  try {
    rmSync(tempDir, { recursive: true, force: true })
  } catch {
    // Best-effort
  }
})

describe('executeManifest', () => {
  it('rejects a copy whose code no longer matches the fingerprint', async () => {
    const entry = join(
      installDir,
      'resources',
      'app.asar.unpacked',
      'out',
      'main',
      'daemon-entry.js'
    )
    const op = { sourcePath: entry, destRel: 'entry.js', kind: 'file' as const }
    const staging = join(tempDir, 'staging')
    const fingerprinted = createHash('sha256').update('require("./chunks/a.js")').digest('hex')

    await executeManifest([op], staging, {
      isCode: (rel) => rel === 'entry.js',
      expected: new Map([['entry.js', fingerprinted]])
    })
    expect(readFileSync(join(staging, 'entry.js'), 'utf8')).toBe('require("./chunks/a.js")')

    writeFileSync(entry, 'changed after fingerprinting')
    await expect(
      executeManifest([op], join(tempDir, 'staging-2'), {
        isCode: (rel) => rel === 'entry.js',
        expected: new Map([['entry.js', fingerprinted]])
      })
    ).rejects.toThrow('code changed while copying')
  })
})

describe('windows-power daemon host manifest', () => {
  it('copies and fingerprints the windows-power addon required by the daemon opt-out', async () => {
    const sources = {
      appDir: installDir,
      execPath: join(installDir, 'Orca.exe'),
      resourcesPath: join(installDir, 'resources'),
      entrySourcePath: join(
        installDir,
        'resources',
        'app.asar.unpacked',
        'out',
        'main',
        'daemon-entry.js'
      ),
      entryRelPath: 'resources/app.asar.unpacked/out/main/daemon-entry.js',
      windowsProcessTreeDir: join(
        installDir,
        'resources',
        'node_modules',
        '@vscode',
        'windows-process-tree'
      )
    }
    const powerDir = join(installDir, 'resources', 'node_modules', '@orca', 'windows-power')
    const powerOp = buildDaemonHostManifest(sources).find((op) => op.sourcePath === powerDir)
    expect(powerOp?.kind).toBe('dir')
    for (const relative of WINDOWS_POWER_REQUIRED) {
      expect(powerOp?.filter?.(join(powerDir, relative))).toBe(true)
    }
    expect(powerOp?.filter?.(join(powerDir, 'build', 'Release', 'obj', 'addon.obj'))).toBe(false)
    const roots = await inventoryRootsAsync(sources)
    expect(roots).not.toBeNull()
    const rootDests = new Set((roots ?? []).map((root) => root.destRel))
    for (const relative of WINDOWS_POWER_REQUIRED) {
      expect(rootDests.has(`resources/node_modules/@orca/windows-power/${relative}`)).toBe(true)
    }
  })
})

describe('removeDaemonHostTree', () => {
  function hostWithCopy(): string {
    const host = join(tempDir, 'host')
    mkdirSync(join(host, 'nested', 'empty'), { recursive: true })
    writeFileSync(join(host, 'nested', 'file.txt'), 'copy')
    return host
  }

  it('removes a copy without following a junction out of it', async () => {
    const outsideDir = join(tempDir, 'install-dir')
    mkdirSync(outsideDir)
    writeFileSync(join(outsideDir, 'inner.txt'), 'keep')
    const host = hostWithCopy()
    symlinkSync(outsideDir, join(host, 'nested', 'dir-link'), 'junction')

    await removeDaemonHostTree(host)

    expect(existsSync(host)).toBe(false)
    expect(readFileSync(join(outsideDir, 'inner.txt'), 'utf8')).toBe('keep')
  })

  // File symlinks need Developer Mode or SeCreateSymbolicLinkPrivilege on Windows; junctions don't.
  it.skipIf(process.platform === 'win32')(
    'removes a copy without following a file link out of it',
    async () => {
      const outside = join(tempDir, 'install-file.txt')
      writeFileSync(outside, 'keep')
      const host = hostWithCopy()
      symlinkSync(outside, join(host, 'file-link'))

      await removeDaemonHostTree(host)

      expect(existsSync(host)).toBe(false)
      expect(readFileSync(outside, 'utf8')).toBe('keep')
    }
  )
})

describe('pruneOldDaemonHosts', () => {
  it('removes unpinned non-current version dirs, keeping current and pinned', async () => {
    const root = getDaemonHostRootDir()
    for (const v of ['9.9.9', '1.0.0', '2.0.0']) {
      mkdirSync(join(root, v), { recursive: true })
    }
    await pruneOldDaemonHosts({
      status: 'complete',
      versionLiveness: new Map([['2.0.0', { status: 'live' }]])
    })
    expect(existsSync(join(root, '9.9.9'))).toBe(true)
    expect(existsSync(join(root, '2.0.0'))).toBe(true)
    expect(existsSync(join(root, '1.0.0'))).toBe(false)
  })

  it('keeps a version pinned after the snapshot when the removal-time recheck sees it live', async () => {
    const root = getDaemonHostRootDir()
    for (const v of ['9.9.9', '1.0.0', '2.0.0']) {
      mkdirSync(join(root, v), { recursive: true })
    }
    const recheck = vi.fn(async () => ({
      status: 'complete' as const,
      versionLiveness: new Map([['1.0.0', { status: 'live' as const }]])
    }))
    await pruneOldDaemonHosts({ status: 'complete', versionLiveness: new Map() }, recheck)
    expect(existsSync(join(root, '1.0.0'))).toBe(true)
    expect(existsSync(join(root, '2.0.0'))).toBe(false)
    expect(recheck).toHaveBeenCalled()
  })

  it('keeps a host when its pid liveness query is unavailable', async () => {
    const root = getDaemonHostRootDir()
    const runtimeDir = join(userDataDir, 'daemon')
    mkdirSync(join(root, '7.0.0'), { recursive: true })
    mkdirSync(join(root, '6.0.0'), { recursive: true })
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(
      join(runtimeDir, 'daemon-v7.pid'),
      JSON.stringify({ pid: 4242, startedAtMs: null, appVersion: '7.0.0' })
    )
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
    })

    const evidence = collectPinnedDaemonVersions(runtimeDir)
    expect(evidence).toEqual({
      status: 'complete',
      versionLiveness: new Map([
        ['7.0.0', { status: 'unverifiable', reason: 'the daemon process could not be queried' }]
      ])
    })
    await pruneOldDaemonHosts(evidence)

    expect(existsSync(join(root, '7.0.0'))).toBe(true)
    expect(existsSync(join(root, '6.0.0'))).toBe(false)
    killSpy.mockRestore()
  })

  it('keeps a version live when any of its pid records is live', async () => {
    const root = getDaemonHostRootDir()
    const runtimeDir = join(userDataDir, 'daemon')
    mkdirSync(join(root, '7.0.0'), { recursive: true })
    mkdirSync(runtimeDir, { recursive: true })
    // A live daemon must pin its version regardless of directory scan order.
    writeFileSync(
      join(runtimeDir, 'daemon-v7.pid'),
      JSON.stringify({ pid: 5001, startedAtMs: null, appVersion: '7.0.0' })
    )
    writeFileSync(
      join(runtimeDir, 'daemon-v8.pid'),
      JSON.stringify({ pid: 5002, startedAtMs: null, appVersion: '7.0.0' })
    )
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid: number) => {
      if (pid === 5001) {
        return true
      }
      throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
    })

    const evidence = collectPinnedDaemonVersions(runtimeDir)
    expect(evidence).toEqual({
      status: 'complete',
      versionLiveness: new Map([['7.0.0', { status: 'live' }]])
    })
    await pruneOldDaemonHosts(evidence)

    expect(existsSync(join(root, '7.0.0'))).toBe(true)
    killSpy.mockRestore()
  })

  it('vetoes pruning while a pid salvaged from a corrupt record still answers', async () => {
    const root = getDaemonHostRootDir()
    const runtimeDir = join(userDataDir, 'daemon')
    mkdirSync(join(root, '1.0.0'), { recursive: true })
    mkdirSync(runtimeDir, { recursive: true })
    // The complete PID still answers; a torn version field cannot justify quarantining its record.
    const pidPath = join(runtimeDir, 'daemon-v7.pid')
    writeFileSync(pidPath, '{"pid": 4242, "startedAtMs": 17')
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const evidence = collectPinnedDaemonVersions(runtimeDir)

    expect(evidence).toEqual({
      status: 'unverifiable',
      reason:
        'the daemon pid file could not be parsed and salvaged pid 4242 may still be running: daemon-v7.pid'
    })
    expect(existsSync(pidPath)).toBe(true)
    await pruneOldDaemonHosts(evidence)
    expect(existsSync(join(root, '1.0.0'))).toBe(true)
    warnSpy.mockRestore()
    killSpy.mockRestore()
  })
})

describe('collectPinnedDaemonVersions', () => {
  it('pins the relocated versions referenced by pty-host-v1.pid and pty-host-v2.pid across profile and legacy layouts', async () => {
    const runtimeDir = join(userDataDir, 'daemon')
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(
      join(runtimeDir, 'pty-host-v1.pid'),
      JSON.stringify({
        pid: process.pid,
        binaryPath:
          'C:\\Users\\user\\AppData\\Local\\Orca\\daemon-host-profiles\\0123456789abcdef\\1.4.307\\build-abc\\resources\\bin\\orca-terminal-host.exe'
      })
    )
    writeFileSync(
      join(runtimeDir, 'pty-host-v2.pid'),
      JSON.stringify({
        pid: process.pid,
        binaryPath:
          'C:\\Users\\user\\AppData\\Local\\Orca\\daemon-host\\1.4.315\\build-xyz\\resources\\bin\\orca-terminal-host.exe'
      })
    )
    expect(collectPinnedDaemonVersions(runtimeDir)).toEqual({
      status: 'complete',
      versionLiveness: new Map([
        ['1.4.307', { status: 'live' }],
        ['1.4.315', { status: 'live' }]
      ])
    })
    writeFileSync(
      join(runtimeDir, 'pty-host-v1.pid'),
      JSON.stringify({
        pid: process.pid,
        binaryPath:
          'C:\\Users\\user\\AppData\\Local\\Orca\\daemon-host\\1.4.306\\build-def\\resources\\bin\\orca-terminal-host.exe'
      })
    )
    expect(collectPinnedDaemonVersions(runtimeDir)).toEqual({
      status: 'complete',
      versionLiveness: new Map([
        ['1.4.306', { status: 'live' }],
        ['1.4.315', { status: 'live' }]
      ])
    })
  })
})
