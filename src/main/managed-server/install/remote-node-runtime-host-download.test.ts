import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DesktopDownloadUnreachableError,
  materializeNodeRuntimeArchive,
  nodeRuntimeArchiveCachePath
} from '../../node-runtime/pinned-runtime-materializer'
import { ReleaseMismatchError } from '../../node-runtime/runtime-archive-download'
import { setupFailure } from '../../ssh/host-server/ssh-host-server-setup-failure'
import {
  unservedHostServerMessage,
  unservedServerStatus
} from '../../ssh/host-server/ssh-host-unserved-status'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { admitSshManagedServerStatus } from '../../../shared/remote-runtime/ssh/ssh-managed-server-status-admission'
import {
  hostDownloadNodeRuntimeCommand,
  hostNodeRuntimeUrl,
  NodeRuntimeUnreachableError,
  stageNodeRuntimeArchive
} from './remote-node-runtime-host-download'

const tempDirs: string[] = []
const originalMirror = process.env.NODEJS_ORG_MIRROR
const originalNvmMirror = process.env.NVM_NODEJS_ORG_MIRROR

afterEach(() => {
  if (originalMirror === undefined) {
    delete process.env.NODEJS_ORG_MIRROR
  } else {
    process.env.NODEJS_ORG_MIRROR = originalMirror
  }
  if (originalNvmMirror === undefined) {
    delete process.env.NVM_NODEJS_ORG_MIRROR
  } else {
    process.env.NVM_NODEJS_ORG_MIRROR = originalNvmMirror
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Windows SSH node download recovery', () => {
  const windowsHost = getRemoteHostPlatform('win32-x64')

  function stageWithError(error: unknown, signal?: AbortSignal) {
    const exec = vi.fn(async () => '')
    const promise = stageNodeRuntimeArchive({
      host: windowsHost,
      target: 'win32-x64',
      stageDir: 'C:\\stage',
      offlineArchivePath: 'C:\\cache\\node.zip',
      archivePath: async () => {
        throw error
      },
      exec,
      upload: async () => {},
      onLocalStage: () => {},
      signal
    })
    return { exec, promise }
  }

  it('surfaces desktop-only NodeRuntimeUnreachableError for unreachable and mismatched desktop downloads', async () => {
    delete process.env.NODEJS_ORG_MIRROR
    delete process.env.NVM_NODEJS_ORG_MIRROR
    const unreachable = new DesktopDownloadUnreachableError(
      'blocked',
      'https://nodejs.org: connect timeout',
      new Error('ETIMEDOUT')
    )
    const { exec, promise } = stageWithError(unreachable)
    const failure = await promise.catch((error: unknown) => error)

    expect(exec).not.toHaveBeenCalled()
    expect(failure).toBeInstanceOf(NodeRuntimeUnreachableError)
    if (!(failure instanceof NodeRuntimeUnreachableError)) {
      throw failure
    }
    expect(failure.hostDownloadSkipped).toBe(true)
    expect(failure.message).toContain("This computer couldn't download Node")
    expect(failure.message).not.toContain('Neither this computer nor the host')
    expect(failure.message).toContain('C:\\cache\\node.zip')
    expect(setupFailure(failure).nodeDownloadBlocked).toEqual({
      mirror: 'unset',
      hostDownloadSkipped: true
    })

    const mismatch = stageWithError(new ReleaseMismatchError('checksum mismatch'))
    const mismatchFailure = await mismatch.promise.catch((error: unknown) => error)
    expect(mismatchFailure).toBeInstanceOf(NodeRuntimeUnreachableError)
    expect(setupFailure(mismatchFailure).nodeDownloadBlocked).toEqual({
      mirror: 'unset',
      hostDownloadSkipped: true
    })
  })

  it('reports mirror as tried only when a distinct mirror is configured', async () => {
    process.env.NODEJS_ORG_MIRROR = 'https://nodejs.org/dist/'
    const sameFailure = await stageWithError(
      new DesktopDownloadUnreachableError('blocked', 'timeout', new Error('ETIMEDOUT'))
    ).promise.catch((error: unknown) => error)
    expect(setupFailure(sameFailure).nodeDownloadBlocked).toEqual({
      mirror: 'unset',
      hostDownloadSkipped: true
    })

    process.env.NODEJS_ORG_MIRROR = 'https://npmmirror.com/mirrors/node/'
    const mirrorFailure = await stageWithError(
      new DesktopDownloadUnreachableError('blocked', 'timeout', new Error('ETIMEDOUT'))
    ).promise.catch((error: unknown) => error)
    expect(setupFailure(mirrorFailure).nodeDownloadBlocked).toEqual({
      mirror: 'tried',
      hostDownloadSkipped: true
    })
  })

  it('preserves acquisition-time mirror metadata when the setting changes mid-download', async () => {
    delete process.env.NODEJS_ORG_MIRROR
    delete process.env.NVM_NODEJS_ORG_MIRROR
    const addedMidDownload = await stageNodeRuntimeArchive({
      host: windowsHost,
      target: 'win32-x64',
      stageDir: 'C:\\stage',
      offlineArchivePath: 'C:\\cache\\node.zip',
      archivePath: async () => {
        process.env.NODEJS_ORG_MIRROR = 'https://npmmirror.com/mirrors/node/'
        throw new DesktopDownloadUnreachableError('blocked', 'timeout', new Error('ETIMEDOUT'))
      },
      exec: vi.fn(async () => ''),
      upload: async () => {},
      onLocalStage: () => {}
    }).catch((error: unknown) => error)
    expect(setupFailure(addedMidDownload).nodeDownloadBlocked).toEqual({
      mirror: 'unset',
      hostDownloadSkipped: true
    })

    process.env.NODEJS_ORG_MIRROR = 'https://npmmirror.com/mirrors/node/'
    const removedMidDownload = await stageNodeRuntimeArchive({
      host: windowsHost,
      target: 'win32-x64',
      stageDir: 'C:\\stage',
      offlineArchivePath: 'C:\\cache\\node.zip',
      archivePath: async () => {
        delete process.env.NODEJS_ORG_MIRROR
        throw new DesktopDownloadUnreachableError('blocked', 'timeout', new Error('ETIMEDOUT'))
      },
      exec: vi.fn(async () => ''),
      upload: async () => {},
      onLocalStage: () => {}
    }).catch((error: unknown) => error)
    expect(setupFailure(removedMidDownload).nodeDownloadBlocked).toEqual({
      mirror: 'tried',
      hostDownloadSkipped: true
    })
  })

  it('rethrows local disk errors and aborted signals without nodeDownloadBlocked metadata', async () => {
    const diskError = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const thrownDisk = await stageWithError(diskError).promise.catch((error: unknown) => error)
    expect(thrownDisk).toBe(diskError)
    expect(setupFailure(thrownDisk).nodeDownloadBlocked).toBeUndefined()

    const controller = new AbortController()
    controller.abort()
    const unreachable = new DesktopDownloadUnreachableError(
      'blocked',
      'aborted',
      new Error('abort')
    )
    const thrownAbort = await stageWithError(unreachable, controller.signal).promise.catch(
      (error: unknown) => error
    )
    expect(thrownAbort).toBe(unreachable)
    expect(setupFailure(thrownAbort).nodeDownloadBlocked).toBeUndefined()
  })

  it('surfaces the materializer repair cache path when the primary cache slot is corrupt', async () => {
    const cacheRoot = mkdtempSync(join(tmpdir(), 'orca-node-repair-path-'))
    tempDirs.push(cacheRoot)
    const primaryPath = nodeRuntimeArchiveCachePath('win32-x64', cacheRoot)
    const expectedRepairPath = join(
      cacheRoot,
      'node',
      'archives',
      `repair-1-${basename(primaryPath)}`
    )
    mkdirSync(join(cacheRoot, 'node', 'archives'), { recursive: true })
    writeFileSync(primaryPath, 'corrupt')
    const fetcher = vi.fn(async () => {
      throw new Error('offline')
    })
    const runStage = () =>
      stageNodeRuntimeArchive({
        host: windowsHost,
        target: 'win32-x64',
        stageDir: 'C:\\stage',
        offlineArchivePath: primaryPath,
        archivePath: () =>
          materializeNodeRuntimeArchive('win32-x64', cacheRoot, { fetcher, retryDelaysMs: [] }),
        exec: vi.fn(async () => ''),
        upload: async () => {},
        onLocalStage: () => {}
      }).catch((error: unknown) => error)

    delete process.env.NODEJS_ORG_MIRROR
    delete process.env.NVM_NODEJS_ORG_MIRROR
    const noMirrorFailure = await runStage()
    expect(noMirrorFailure).toBeInstanceOf(NodeRuntimeUnreachableError)
    if (!(noMirrorFailure instanceof NodeRuntimeUnreachableError)) {
      throw noMirrorFailure
    }
    expect(noMirrorFailure.offlineArchivePath).toBe(expectedRepairPath)
    expect(noMirrorFailure.message).toContain(expectedRepairPath)
    expect(noMirrorFailure.message).not.toContain(`copy it to ${primaryPath} on this computer`)

    process.env.NODEJS_ORG_MIRROR = 'https://npmmirror.com/mirrors/node/'
    const mirrorFailure = await runStage()
    expect(mirrorFailure).toBeInstanceOf(NodeRuntimeUnreachableError)
    if (!(mirrorFailure instanceof NodeRuntimeUnreachableError)) {
      throw mirrorFailure
    }
    expect(mirrorFailure.offlineArchivePath).toBe(expectedRepairPath)
    expect(mirrorFailure.message).toContain(expectedRepairPath)
    expect(setupFailure(mirrorFailure).nodeDownloadBlocked).toEqual({
      mirror: 'tried',
      hostDownloadSkipped: true
    })
  })

  it('rethrows coded local mirror errors instead of wrapping them with official fallback network failures', async () => {
    const cacheRoot = mkdtempSync(join(tmpdir(), 'orca-node-mirror-local-error-'))
    tempDirs.push(cacheRoot)
    process.env.NODEJS_ORG_MIRROR = 'https://npmmirror.com/mirrors/node/'
    delete process.env.NVM_NODEJS_ORG_MIRROR
    const diskError = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith('https://npmmirror.com/')) {
        throw diskError
      }
      throw new Error('offline')
    })

    const thrown = await stageNodeRuntimeArchive({
      host: windowsHost,
      target: 'win32-x64',
      stageDir: 'C:\\stage',
      offlineArchivePath: nodeRuntimeArchiveCachePath('win32-x64', cacheRoot),
      archivePath: () =>
        materializeNodeRuntimeArchive('win32-x64', cacheRoot, { fetcher, retryDelaysMs: [] }),
      exec: vi.fn(async () => ''),
      upload: async () => {},
      onLocalStage: () => {}
    }).catch((error: unknown) => error)

    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(thrown).toBe(diskError)
    expect(setupFailure(thrown).nodeDownloadBlocked).toBeUndefined()
  })

  it('rethrows coded local mirror errors when official fallback returns a release mismatch', async () => {
    const cacheRoot = mkdtempSync(join(tmpdir(), 'orca-node-mirror-mismatch-'))
    tempDirs.push(cacheRoot)
    process.env.NODEJS_ORG_MIRROR = 'https://npmmirror.com/mirrors/node/'
    delete process.env.NVM_NODEJS_ORG_MIRROR
    const diskError = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith('https://npmmirror.com/')) {
        throw diskError
      }
      return new Response(null, { status: 404, statusText: 'Not Found' })
    })

    const thrown = await stageNodeRuntimeArchive({
      host: windowsHost,
      target: 'win32-x64',
      stageDir: 'C:\\stage',
      offlineArchivePath: nodeRuntimeArchiveCachePath('win32-x64', cacheRoot),
      archivePath: () =>
        materializeNodeRuntimeArchive('win32-x64', cacheRoot, { fetcher, retryDelaysMs: [] }),
      exec: vi.fn(async () => ''),
      upload: async () => {},
      onLocalStage: () => {}
    }).catch((error: unknown) => error)

    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(thrown).toBe(diskError)
    expect(setupFailure(thrown).nodeDownloadBlocked).toBeUndefined()
  })
})

describe('hostDownloadSkipped status round-trip and mirror deduplication', () => {
  it('preserves hostDownloadSkipped: true on admission and rejects non-true values', () => {
    const decision = {
      route: 'unserved' as const,
      reason: 'failed' as const,
      nodeDownloadBlocked: { mirror: 'unset' as const, hostDownloadSkipped: true as const }
    }
    const status = unservedServerStatus(decision)
    expect(admitSshManagedServerStatus(status)).toEqual({ managedServer: status })
    expect(unservedHostServerMessage(decision)).toContain('This computer couldn’t download Node.js')
    expect(unservedHostServerMessage(decision)).not.toContain('Neither this computer nor this host')

    expect(
      admitSshManagedServerStatus({
        kind: 'relay',
        reason: 'failed',
        nodeDownloadBlocked: { mirror: 'unset', hostDownloadSkipped: 'yes' }
      })
    ).toEqual({
      managedServer: {
        kind: 'relay',
        reason: 'failed',
        nodeDownloadBlocked: { mirror: 'unset' }
      }
    })

    const dualDecision = {
      route: 'unserved' as const,
      reason: 'failed' as const,
      nodeDownloadBlocked: { mirror: 'unset' as const }
    }
    expect(unservedHostServerMessage(dualDecision)).toContain('Neither this computer nor this host')
  })

  it('deduplicates official mirror URLs in both host and desktop downloads', async () => {
    const linuxHost = getRemoteHostPlatform('linux-x64')
    const officialHost = new URL(hostNodeRuntimeUrl('linux-x64-glibc')).host
    for (const mirror of ['https://nodejs.org/dist', 'https://nodejs.org/dist/']) {
      const cmd = hostDownloadNodeRuntimeCommand(linuxHost, {
        stageDir: '/tmp/stage',
        target: 'linux-x64-glibc',
        mirror
      })
      expect(cmd).toContain('orca_dl_n=1')
      expect(cmd).not.toContain('the mirror set on this computer')
      expect(cmd).toContain(officialHost)
    }

    const withDistinctMirror = hostDownloadNodeRuntimeCommand(linuxHost, {
      stageDir: '/tmp/stage',
      target: 'linux-x64-glibc',
      mirror: 'https://npmmirror.com/mirrors/node/'
    })
    expect(withDistinctMirror).toContain('orca_dl_n=2')
    expect(withDistinctMirror).toContain('the mirror set on this computer')
    expect(withDistinctMirror).toContain(officialHost)

    process.env.NODEJS_ORG_MIRROR = 'https://nodejs.org/dist'
    delete process.env.NVM_NODEJS_ORG_MIRROR
    const cacheRoot = mkdtempSync(join(tmpdir(), 'orca-node-mirror-dedupe-'))
    tempDirs.push(cacheRoot)
    const fetcher = vi.fn(async () => {
      throw new Error('offline')
    })
    await expect(
      materializeNodeRuntimeArchive('win32-x64', cacheRoot, { fetcher, retryDelaysMs: [] })
    ).rejects.toBeInstanceOf(DesktopDownloadUnreachableError)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
