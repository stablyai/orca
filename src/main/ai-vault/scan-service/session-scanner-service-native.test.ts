import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  getNativeScanner,
  prepareNativeScanner,
  resolveNativeScanner,
  supportsNativeScannerRoots
} from './session-scanner-service-native'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'

const local = {
  platform: 'darwin' as const,
  arch: 'arm64',
  desktop: true,
  packaged: true,
  appPath: '/orca/app',
  resourcesPath: '/orca/resources',
  release: 'darwin',
  argv: [],
  env: { ORCA_USE_RUST_SCANNER: '1' }
}

describe('native scanner selection', () => {
  it('selects the staged binary only for an opted-in local desktop with an executable', async () => {
    expect(await resolveNativeScanner(local, () => true)).toBe(
      join(local.resourcesPath, 'bin', 'orca-session-scanner')
    )
    expect(await resolveNativeScanner({ ...local, env: {} }, () => true)).toBeNull()
    expect(await resolveNativeScanner(local, () => false)).toBeNull()
    expect(await resolveNativeScanner({ ...local, argv: ['--serve'] }, () => true)).toBeNull()
    expect(await resolveNativeScanner({ ...local, desktop: false }, () => true)).toBeNull()
    expect(await resolveNativeScanner({ ...local, platform: 'win32' }, () => true)).toBeNull()
  })

  it('keeps Linux on Node even when a linked worktree binary exists', async () => {
    const linux = { ...local, packaged: false, platform: 'linux' as const, arch: 'x64' }
    expect(await resolveNativeScanner(linux, () => true)).toBeNull()
  })

  it('falls back to Node when roots include unsupported sources', () => {
    expect(supportsNativeScannerRoots(null)).toBe(true)
    expect(supportsNativeScannerRoots({ claudeProjectsDir: '/tmp/claude', wslHomeDirs: [] })).toBe(
      true
    )
    expect(supportsNativeScannerRoots({ wslHomeDirs: ['/home/user'] })).toBe(false)
    expect(supportsNativeScannerRoots({ wslOpenCodeReaders: [{}] })).toBe(false)
    expect(supportsNativeScannerRoots({ devinAccountCliDirs: ['/tmp/devin'] })).toBe(false)
    expect(supportsNativeScannerRoots({ orcaJournalDbPath: '/tmp/journal.db' })).toBe(true)
    expect(
      supportsNativeScannerRoots({
        claudeProjectsDir: '/tmp/claude',
        codexSessionsDir: '/tmp/codex',
        geminiSessionsDir: '/tmp/gemini',
        antigravityBrainDir: '/tmp/ag-brain',
        antigravityAppHome: '/tmp/home',
        includeAntigravityIdeSessions: true,
        piSessionsDir: '/tmp/pi',
        ompSessionsDir: '/tmp/omp',
        opencodeDbPaths: ['/tmp/opencode.db'],
        orcaJournalDbPath: '/tmp/journal.db',
        wslHomeDirs: [],
        wslOpenCodeReaders: [],
        devinAccountCliDirs: []
      })
    ).toBe(true)
  })
})

// Order matters: the later tests turn the native scanner off for the rest of this file.
describe('native scanner fallback', () => {
  it('looks up the binary before the first child is chosen', async () => {
    const chosen: (string | null)[] = []
    const client = new AiVaultScannerServiceClient({
      init: () => ({ sessionParseCache: null, sessionSearch: null }),
      prepareSpawn: () => prepareNativeScanner(local, () => true),
      processFactory: () => {
        chosen.push(getNativeScanner())
        throw new Error('stop')
      }
    })
    await expect(
      client.request({ type: 'request', operation: 'titles', requests: [] })
    ).rejects.toThrow('stop')
    expect(chosen[0]).toBe(join(local.resourcesPath, 'bin', 'orca-session-scanner'))
    client.dispose()
  })

  it('replays a request on the next child when the native one needs Node', async () => {
    const answers = [
      { type: 'needsNode' },
      { type: 'result', operation: 'titles', value: { titles: [] } }
    ]
    let spawned = 0
    const client = new AiVaultScannerServiceClient({
      init: () => ({ sessionParseCache: null, sessionSearch: null }),
      processFactory: () => {
        const answer = answers[spawned++]
        const child = Object.assign(new EventEmitter(), {
          connected: true,
          kill: () => true,
          unref: () => undefined,
          send: (message: { type: string; id?: number }) => {
            const reply =
              message.type === 'init'
                ? { type: 'ready', protocol: 2, pid: 1 }
                : message.type === 'request' && { ...answer, id: message.id }
            if (reply) {
              queueMicrotask(() => child.emit('message', reply))
            }
            return true
          }
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client uses only these members.
        return child as unknown as ChildProcess
      }
    })
    await expect(
      client.request({ type: 'request', operation: 'titles', requests: [] })
    ).resolves.toEqual({ titles: [] })
    expect(spawned).toBe(2)
    expect(getNativeScanner()).toBeNull()
    client.dispose()
  })

  it('stops selecting a binary that exits before it is ready', async () => {
    vi.resetModules()
    const native = await import('./session-scanner-service-native')
    await native.prepareNativeScanner(local, () => true)
    expect(native.getNativeScanner()).not.toBeNull()
    const child = spawn(process.execPath, ['-e', 'process.exit(1)'])
    native.watchNativeScannerStart(child)
    await once(child, 'exit')
    expect(native.getNativeScanner()).toBeNull()
  })

  it('stops selecting a native child that misses its ready deadline only', async () => {
    vi.resetModules()
    const native = await import('./session-scanner-service-native')
    await native.prepareNativeScanner(local, () => true)
    const other = new EventEmitter() as unknown as ChildProcess
    native.disableNativeScannerForChild(other)
    expect(native.getNativeScanner()).not.toBeNull()
    const child = new EventEmitter() as unknown as ChildProcess
    native.nativeScannerChildren.add(child)
    native.disableNativeScannerForChild(child)
    expect(native.getNativeScanner()).toBeNull()
  })
})
