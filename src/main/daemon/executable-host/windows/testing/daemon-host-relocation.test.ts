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
import { setAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { createHash } from 'node:crypto'
import { buildInstallFixture } from './daemon-host-relocation.test-fixture'
import { buildDaemonHostManifest, executeManifest } from '../daemon-host-manifest'
import { removeDaemonHostTree } from '../daemon-host-tree-walk'
import { collectPinnedDaemonVersions } from '../daemon-host-pinned-versions'
import { getDaemonHostRootDir } from '../daemon-host-relocation'
import { pruneOldDaemonHosts } from '../daemon-host-prune'

let tempDir: string
let userDataDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(os.tmpdir(), 'daemon-host-relocation-'))
  userDataDir = join(tempDir, 'userData')
  mkdirSync(userDataDir, { recursive: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  try {
    rmSync(tempDir, { recursive: true, force: true })
  } catch {
    // Best-effort
  }
})

describe('executeManifest', () => {
  it('copies node-pty when an install ancestor looks like a foreign prebuild', async () => {
    const foreignPrebuild = process.arch === 'arm64' ? 'win32-x64' : 'win32-arm64'
    const appDir = join(tempDir, 'prebuilds', foreignPrebuild, 'Orca')
    const resourcesPath = join(appDir, 'resources')
    const entryRelPath = 'resources/app.asar.unpacked/out/main/daemon-entry.js'
    const nodePtyRel = 'resources/node_modules/node-pty'
    buildInstallFixture(appDir)
    writeFileSync(join(appDir, nodePtyRel, 'package.json'), '{"name":"node-pty"}')
    const manifest = buildDaemonHostManifest({
      appDir,
      resourcesPath,
      execPath: join(appDir, 'Orca.exe'),
      entrySourcePath: join(appDir, entryRelPath),
      entryRelPath,
      windowsProcessTreeDir: join(resourcesPath, 'node_modules', '@vscode', 'windows-process-tree')
    })
    const staging = join(tempDir, 'staging')

    await executeManifest(manifest, staging)

    const copiedNodePty = join(staging, nodePtyRel)
    expect(readFileSync(join(copiedNodePty, 'package.json'), 'utf8')).toBe('{"name":"node-pty"}')
    expect(readFileSync(join(copiedNodePty, 'build', 'Release', 'conpty.node'), 'utf8')).toBe(
      'native'
    )
    expect(existsSync(join(copiedNodePty, 'prebuilds', `win32-${process.arch}`, 'pty.node'))).toBe(
      true
    )
    expect(existsSync(join(copiedNodePty, 'prebuilds', foreignPrebuild))).toBe(false)
    expect(existsSync(join(copiedNodePty, 'build', 'Release', 'conpty.pdb'))).toBe(false)
  })

  it('rejects a copy whose code no longer matches the fingerprint', async () => {
    const installDir = join(tempDir, 'app')
    buildInstallFixture(installDir)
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
  const originalPlatform = process.platform

  beforeEach(() => {
    setAppEnvironment({
      getPath: () => userDataDir,
      getAppPath: () => join(tempDir, 'app', 'resources', 'app.asar'),
      getVersion: () => '9.9.9',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    vi.stubEnv('LOCALAPPDATA', join(tempDir, 'localAppData'))
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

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
