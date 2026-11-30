import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { c as createTar } from 'tar'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCAD_LOCAL_SERVE_SELECTION_ENTRY } from '../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import {
  ORCAD_TARBALL_CURRENT_LINK,
  ORCAD_TARBALL_LAUNCHER_REL,
  ORCAD_TARBALL_RELEASES_DIR,
  ORCAD_TARBALL_SHA256SUMS_FILENAME,
  detectOrcadTarballInstall,
  resolveOrcadCurrentReleasePath
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import { readOrcadUpdateStateSync } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-update-state'
import { cleanupAfterHealthyOrcadUpdate } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-migration'
import type { ServeReadiness } from '../../server/serve-readiness'
import { OrcadRemoteUpdater } from './orcad-remote-updater'
import { settlePendingOrcadUpdateHealth } from './orcad-update-health'

const tempDirs: string[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const dir of tempDirs.splice(0)) {
    chmodSync(dir, 0o755)
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeReleaseTree(
  dir: string,
  version: string,
  options: { target?: string; launcherScript?: string } = {}
): void {
  const target = options.target ?? 'linux-x64-glibc'
  mkdirSync(join(dir, 'bin'), { recursive: true })
  mkdirSync(join(dir, 'orcad', 'out', 'cli'), { recursive: true })
  mkdirSync(join(dir, 'out', 'main'), { recursive: true })
  mkdirSync(join(dir, 'runtimes', 'node-test', 'bin'), { recursive: true })
  const launcherPath = join(dir, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
  writeFileSync(launcherPath, options.launcherScript ?? `#!/bin/sh\necho "orca ${version}"\n`, {
    mode: 0o755
  })
  chmodSync(launcherPath, 0o755)
  writeFileSync(join(dir, 'orcad', 'orcad-server.js'), '// server\n')
  writeFileSync(join(dir, 'orcad', 'out', 'cli', 'index.js'), '// cli\n')
  const selectionEntry = join(dir, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
  mkdirSync(dirname(selectionEntry), { recursive: true })
  writeFileSync(selectionEntry, '// select\n')
  writeFileSync(join(dir, 'runtimes', 'node-test', 'bin', 'node'), '#!/bin/sh\nexit 0\n', {
    mode: 0o755
  })
  writeFileSync(
    join(dir, 'VERSION'),
    `orca ${version}\norcad 0.1.0+deadbeef1234\nnode 24.22.3\ntarget ${target}\n`
  )
  writeFileSync(join(dir, 'LICENSE'), 'MIT\n')
}

async function packTestTarball(
  version: string,
  arch: 'x64' | 'arm64' = 'x64'
): Promise<{
  bytes: Buffer
  sha256: string
  asset: string
}> {
  const work = await makeTempDir('orca-tarball-pack-')
  const topDir = `orca-server-${version}-linux-${arch}`
  writeReleaseTree(join(work, topDir), version, { target: `linux-${arch}-glibc` })
  const asset = `orca-server-linux-${arch}.tar.gz`
  const archivePath = join(work, asset)
  createTar({ file: archivePath, sync: true, cwd: work, gzip: true, portable: true }, [topDir])
  const bytes = readFileSync(archivePath)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return { bytes, sha256, asset }
}

async function startReleaseServer(config: {
  latestTag: string
  sumsText: string
  archiveAsset: string
  archiveBytes: Buffer
}): Promise<string> {
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === '/releases/latest') {
      res.writeHead(302, { Location: `/releases/tag/${config.latestTag}` })
      res.end()
      return
    }
    if (url === `/releases/download/${config.latestTag}/${ORCAD_TARBALL_SHA256SUMS_FILENAME}`) {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end(config.sumsText)
      return
    }
    if (url === `/releases/download/${config.latestTag}/${config.archiveAsset}`) {
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Length': String(config.archiveBytes.byteLength)
      })
      res.end(config.archiveBytes)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Could not bind test release server')
  }
  return `http://127.0.0.1:${address.port}/releases`
}

function makeReadiness(options: { healthy: boolean; runtimeId?: string }): ServeReadiness {
  return {
    runtimeId: options.runtimeId ?? 'rt_new',
    boundEndpoint: options.healthy ? 'ws://127.0.0.1:6768' : null,
    advertisedEndpoint: options.healthy ? 'ws://127.0.0.1:6768' : null,
    managedWslCliReconciliation: 'settled',
    pairing: { available: false, reason: 'disabled_by_operator', guidance: '' },
    health: {
      buildHash: 'abc123',
      buildVersion: '0.1.0+deadbeef1234',
      nodeVersion: process.versions.node,
      nodeAbi: process.versions.modules ?? '127',
      platform: 'linux',
      arch: 'x64',
      pid: process.pid,
      terminalDaemon: {
        state: options.healthy ? 'live' : 'degraded',
        ownsFreshSessions: options.healthy,
        pid: options.healthy ? 999 : null,
        buildVersion: '1.4.285',
        entryPath: null,
        protocolVersion: 1,
        cgroupUnit: null,
        selfTest: {
          ok: options.healthy,
          coverage: 'pty-spawn',
          verdict: options.healthy ? 'healthy' : 'no-daemon',
          durationMs: 5
        }
      }
    }
  }
}

describe('OrcadRemoteUpdater', () => {
  it('gates capability off for unsupervised, read-only, and non-Linux hosts', async () => {
    const root = await makeTempDir('orca-gate-')
    writeReleaseTree(root, '1.4.214')
    const install = detectOrcadTarballInstall(root)
    expect(install?.layout).toBe('flat')

    const supervised = new OrcadRemoteUpdater({
      install: install!,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      requestRestart: () => true
    })
    expect(supervised.canAdvertise()).toBe(true)
    expect((await supervised.getSnapshot('rt_1')).support).toEqual({
      installMode: 'supervised-headless-serve',
      automatic: true,
      reason: 'available'
    })

    const unsupervised = new OrcadRemoteUpdater({
      install: install!,
      supervised: false,
      platform: 'linux',
      arch: 'x64',
      requestRestart: () => true
    })
    expect(unsupervised.canAdvertise()).toBe(false)
    expect((await unsupervised.getSnapshot('rt_1')).support).toEqual({
      installMode: 'unsupported-headless-serve',
      automatic: false,
      reason: 'manual-service-update-required'
    })
    await expect(unsupervised.check('rt_1')).rejects.toThrow('remote_update_manual_required')

    const nonLinux = new OrcadRemoteUpdater({
      install: install!,
      supervised: true,
      platform: 'darwin',
      arch: 'arm64',
      requestRestart: () => true
    })
    expect(nonLinux.canAdvertise()).toBe(false)

    // Make install root read-only and verify capability turns off and check refuses.
    chmodSync(root, 0o555)
    try {
      expect(supervised.canAdvertise()).toBe(false)
      expect((await supervised.getSnapshot('rt_1')).support).toEqual({
        installMode: 'unsupported-headless-serve',
        automatic: false,
        reason: 'manual-service-update-required'
      })
      await expect(supervised.check('rt_1')).rejects.toThrow('remote_update_manual_required')
    } finally {
      chmodSync(root, 0o755)
    }
  })

  it('refuses a tarball whose SHA-256 does not match the checksum manifest before extracting', async () => {
    const root = await makeTempDir('orca-checksum-')
    writeReleaseTree(root, '1.4.214')
    const install = detectOrcadTarballInstall(root)!
    const tarball = await packTestTarball('1.4.285')
    const badDigest = '0'.repeat(64)
    const releaseBaseUrl = await startReleaseServer({
      latestTag: 'v1.4.285',
      sumsText: `${badDigest}  ${tarball.asset}\n`,
      archiveAsset: tarball.asset,
      archiveBytes: tarball.bytes
    })
    const extractSpy = vi.fn()
    const updater = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl,
      extractArchive: extractSpy,
      requestRestart: () => true
    })

    const checked = await updater.check('rt_1')
    expect(checked.status).toEqual({ state: 'available', version: '1.4.285', changelog: null })

    const downloading = await updater.download('rt_1')
    expect(downloading.status.state).toBe('downloading')
    await updater.waitForDownload()

    const after = await updater.getSnapshot('rt_1')
    expect(after.status.state).toBe('error')
    if (after.status.state === 'error') {
      expect(after.status.message).toContain('checksum mismatch')
      expect(after.status.failurePhase).toBe('download')
    }
    expect(extractSpy).not.toHaveBeenCalled()
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))).toBe(false)
    expect(existsSync(join(root, ORCAD_TARBALL_CURRENT_LINK))).toBe(false)
  })

  it('migrates a flat install safely, switches current atomically, and cleans up once healthy', async () => {
    const root = await makeTempDir('orca-flat-migrate-')
    writeReleaseTree(root, '1.4.214')
    const install = detectOrcadTarballInstall(root)!
    const tarball = await packTestTarball('1.4.285')
    const releaseBaseUrl = await startReleaseServer({
      latestTag: 'v1.4.285',
      sumsText: `${tarball.sha256}  ${tarball.asset}\n`,
      archiveAsset: tarball.asset,
      archiveBytes: tarball.bytes
    })
    let restartRequested = false
    const updater = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl,
      restartDelayMs: 5,
      requestRestart: () => {
        restartRequested = true
        return true
      }
    })

    await updater.check('rt_old')
    await updater.download('rt_old')
    await updater.waitForDownload()
    expect((await updater.getSnapshot('rt_old')).status).toEqual({
      state: 'downloaded',
      version: '1.4.285'
    })

    const result = await updater.install('rt_old')
    expect(result).toEqual({
      accepted: true,
      fromVersion: '1.4.214',
      targetVersion: '1.4.285',
      runtimeId: 'rt_old'
    })
    // Wait briefly for deferred restart callback so RPC response could flush first.
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(restartRequested).toBe(true)

    // Previous version preserved in releases/1.4.214, current points atomically to releases/1.4.285,
    // and stable launcher delegates to current/bin/orca-ide.
    expect(lstatSync(join(root, ORCAD_TARBALL_CURRENT_LINK)).isSymbolicLink()).toBe(true)
    expect(resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))
    )
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214', 'bin', 'orca-ide'))).toBe(
      true
    )
    expect(readFileSync(join(root, 'bin', 'orca-ide'), 'utf8')).toContain(
      'exec "$root/current/bin/orca-ide" "$@"'
    )
    expect(readOrcadUpdateStateSync(root)).toMatchObject({
      phase: 'pending-health',
      fromVersion: '1.4.214',
      targetVersion: '1.4.285',
      previousRelease: 'releases/1.4.214',
      targetRelease: 'releases/1.4.285'
    })

    // Simulate new release booting healthy and settling the update.
    const nextInstall = detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285')
    )!
    expect(nextInstall.layout).toBe('versioned')
    expect(nextInstall.installRoot).toBe(realpathSync(root))
    const notified: { version: string; runtimeId: string }[] = []
    const settled = await settlePendingOrcadUpdateHealth({
      install: nextInstall,
      readiness: makeReadiness({ healthy: true, runtimeId: 'rt_new' }),
      appVersion: '1.4.285',
      requestFailedExit: vi.fn(),
      notifyReady: (version, runtimeId) => notified.push({ version, runtimeId })
    })
    expect(settled.outcome).toBe('confirmed')
    expect(notified).toEqual([{ version: '1.4.285', runtimeId: 'rt_new' }])
    await settled.cleanup
    expect(readOrcadUpdateStateSync(root)).toBeNull()
    // Migrated flat leftovers at root are cleaned while previous release stays for rollback.
    expect(existsSync(join(root, 'orcad'))).toBe(false)
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'))).toBe(true)
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))).toBe(true)
  })

  it('rolls current back to the previous release when the new version fails its health check', async () => {
    const root = await makeTempDir('orca-rollback-')
    writeReleaseTree(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'), '1.4.214')
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(
      join(root, 'bin', 'orca-ide'),
      '#!/bin/sh\nroot=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)\nexec "$root/current/bin/orca-ide" "$@"\n',
      { mode: 0o755 }
    )
    symlinkSync('releases/1.4.214', join(root, ORCAD_TARBALL_CURRENT_LINK))

    const install = detectOrcadTarballInstall(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'))!
    expect(install.layout).toBe('versioned')
    const tarball = await packTestTarball('1.4.285')
    const releaseBaseUrl = await startReleaseServer({
      latestTag: 'v1.4.285',
      sumsText: `${tarball.sha256}  ${tarball.asset}\n`,
      archiveAsset: tarball.asset,
      archiveBytes: tarball.bytes
    })
    const updater = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl,
      restartDelayMs: 5,
      requestRestart: () => true
    })

    await updater.check('rt_old')
    await updater.download('rt_old')
    await updater.waitForDownload()
    await updater.install('rt_old')
    expect(resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))
    )

    // New release fails terminal daemon health check -> rolls back pointer and requests non-zero exit.
    const nextInstall = detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285')
    )!
    const failedExit = vi.fn()
    const notifyReady = vi.fn()
    const settled = await settlePendingOrcadUpdateHealth({
      install: nextInstall,
      readiness: makeReadiness({ healthy: false }),
      appVersion: '1.4.285',
      requestFailedExit: failedExit,
      notifyReady
    })
    expect(settled.outcome).toBe('rolled-back')
    expect(failedExit).toHaveBeenCalledTimes(1)
    expect(notifyReady).not.toHaveBeenCalled()
    expect(resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'))
    )
    expect(readOrcadUpdateStateSync(root)).toMatchObject({
      phase: 'rolled-back',
      fromVersion: '1.4.214',
      targetVersion: '1.4.285'
    })

    // Previous release boots back up and surfaces the rollback error to clients once.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const recovered = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      requestRestart: () => true
    })
    const snapshot = await recovered.getSnapshot('rt_recovered')
    expect(snapshot.appVersion).toBe('1.4.214')
    expect(snapshot.status.state).toBe('error')
    if (snapshot.status.state === 'error') {
      expect(snapshot.status.message).toContain('rolled back')
    }
    expect(errorSpy).toHaveBeenCalled()
  })

  it('reports not-available when already on the latest version and rejects non-loopback HTTP overrides', async () => {
    const root = await makeTempDir('orca-current-')
    writeReleaseTree(root, '1.4.285')
    const install = detectOrcadTarballInstall(root)!
    const tarball = await packTestTarball('1.4.285')
    const releaseBaseUrl = await startReleaseServer({
      latestTag: 'v1.4.285',
      sumsText: `${tarball.sha256}  ${tarball.asset}\n`,
      archiveAsset: tarball.asset,
      archiveBytes: tarball.bytes
    })
    const upToDate = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl,
      requestRestart: () => true
    })
    expect((await upToDate.check('rt_1')).status).toEqual({
      state: 'not-available',
      userInitiated: true
    })

    const insecure = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl: 'http://example.com/releases',
      requestRestart: () => true
    })
    const insecureResult = await insecure.check('rt_1')
    expect(insecureResult.status.state).toBe('error')
  })

  it('prunes superseded abandoned downloads, enforces HTTPS redirects, serializes RPCs, and acknowledges ready before cleanup', async () => {
    const root = await makeTempDir('orca-repair-checks-')
    writeReleaseTree(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.200'), '1.4.200')
    writeReleaseTree(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'), '1.4.214')
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(
      join(root, 'bin', 'orca-ide'),
      '#!/bin/sh\nroot=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)\nexec "$root/current/bin/orca-ide" "$@"\n',
      { mode: 0o755 }
    )
    symlinkSync('releases/1.4.214', join(root, ORCAD_TARBALL_CURRENT_LINK))
    const install = detectOrcadTarballInstall(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'))!

    // Download 1.4.285 then 1.4.286 without installing -> 1.4.285 is pruned while rollback 1.4.200 stays.
    const t1 = await packTestTarball('1.4.285')
    const url1 = await startReleaseServer({
      latestTag: 'v1.4.285',
      sumsText: `${t1.sha256}  ${t1.asset}\n`,
      archiveAsset: t1.asset,
      archiveBytes: t1.bytes
    })
    const u1 = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl: url1,
      requestRestart: () => true
    })
    await u1.check('rt_1')
    await u1.download('rt_1')
    await u1.waitForDownload()
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))).toBe(true)

    const t2 = await packTestTarball('1.4.286')
    const url2 = await startReleaseServer({
      latestTag: 'v1.4.286',
      sumsText: `${t2.sha256}  ${t2.asset}\n`,
      archiveAsset: t2.asset,
      archiveBytes: t2.bytes
    })
    const u2 = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl: url2,
      restartDelayMs: 5,
      requestRestart: () => true
    })
    // Concurrent checks are serialized synchronously.
    const [firstCheck, secondCheck] = await Promise.allSettled([u2.check('rt_1'), u2.check('rt_1')])
    expect(firstCheck.status).toBe('fulfilled')
    expect(secondCheck.status).toBe('rejected')

    await u2.download('rt_1')
    await u2.waitForDownload()
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.286'))).toBe(true)
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))).toBe(false)
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.200'))).toBe(true)

    // Concurrent installs admit only one caller.
    const [firstInstall, secondInstall] = await Promise.allSettled([
      u2.install('rt_1'),
      u2.install('rt_1')
    ])
    expect(firstInstall.status).toBe('fulfilled')
    expect(secondInstall.status).toBe('rejected')

    // HTTPS redirect downgrade to http:// is rejected.
    const downgradeUpdater = new OrcadRemoteUpdater({
      install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      fetcher: async (url) => {
        if (url.endsWith('/latest')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://github.com/stablyai/orca/releases/tag/v1.4.290' }
          })
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'http://cdn.example.com/orca-server-sha256sums.txt' }
        })
      },
      requestRestart: () => true
    })
    const downgradeCheck = await downgradeUpdater.check('rt_1')
    expect(downgradeCheck.status.state).toBe('error')
    if (downgradeCheck.status.state === 'error') {
      expect(downgradeCheck.status.message).toContain('HTTPS')
    }

    // Health acknowledgement fires immediately even while background cleanup is still pending.
    let releaseCleanup: (() => void) | null = null
    const nextInstall = detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.286')
    )!
    const notified: string[] = []
    const settled = await settlePendingOrcadUpdateHealth({
      install: nextInstall,
      readiness: makeReadiness({ healthy: true, runtimeId: 'rt_286' }),
      appVersion: '1.4.286',
      requestFailedExit: vi.fn(),
      notifyReady: (version) => notified.push(version),
      runCleanup: () =>
        new Promise<void>((resolve) => {
          releaseCleanup = resolve
        })
    })
    expect(settled.outcome).toBe('confirmed')
    expect(notified).toEqual(['1.4.286'])
    releaseCleanup!()
    await settled.cleanup
  })

  it('preserves live current and newly accepted releases during concurrent pruning and multi-profile downloads', async () => {
    const root = await makeTempDir('orca-prune-safety-')
    writeReleaseTree(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'), '1.4.214')
    writeReleaseTree(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'), '1.4.285')
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(
      join(root, 'bin', 'orca-ide'),
      '#!/bin/sh\nroot=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)\nexec "$root/current/bin/orca-ide" "$@"\n',
      { mode: 0o755 }
    )
    // Profile 1 already moved `current` to 1.4.285 while Profile 2 is still serving 1.4.214.
    symlinkSync('releases/1.4.285', join(root, ORCAD_TARBALL_CURRENT_LINK))
    const profile2Install = detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214')
    )!
    const t286 = await packTestTarball('1.4.286')
    const url286 = await startReleaseServer({
      latestTag: 'v1.4.286',
      sumsText: `${t286.sha256}  ${t286.asset}\n`,
      archiveAsset: t286.asset,
      archiveBytes: t286.bytes
    })
    const profile2Updater = new OrcadRemoteUpdater({
      install: profile2Install,
      supervised: true,
      platform: 'linux',
      arch: 'x64',
      releaseBaseUrl: url286,
      restartDelayMs: 5,
      requestRestart: () => true
    })
    await profile2Updater.check('rt_p2')
    await profile2Updater.download('rt_p2')
    await profile2Updater.waitForDownload()
    // Profile 2 staging 1.4.286 must NOT delete Profile 1's live `current` release (1.4.285).
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))).toBe(true)
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.286'))).toBe(true)
    expect(resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))
    )

    // Now install 1.4.286 (switching current -> 1.4.286) and run delayed cleanup for 1.4.285:
    // background cleanup must NOT delete the newly accepted 1.4.286 release.
    await profile2Updater.install('rt_p2')
    await cleanupAfterHealthyOrcadUpdate(root, '1.4.285', '1.4.214')
    expect(existsSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.286'))).toBe(true)
    expect(resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.286'))
    )
  })
})
