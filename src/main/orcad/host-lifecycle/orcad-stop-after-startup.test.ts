import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  closeRemoteServerUpdater,
  configureRemoteServerUpdater,
  resetRemoteServerUpdaterForTests
} from '../../runtime/hosts/management/remote-server-updater'
import { createOrcadRemoteUpdaterController } from '../updates/orcad-remote-updater'
import { installOrcadShutdownSignals } from './orcad-lifecycle'
import { stopOrcadAfterStartup } from './orcad-stop-after-startup'

const roots: string[] = []
afterEach(async () => {
  resetRemoteServerUpdaterForTests()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** A 1.4.300 server offered 1.4.301 whose download makes no progress, through the real staging entry. */
async function serverWithStalledDownload(events: string[]) {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orcad-stop-'))
  roots.push(userDataPath)
  const updater = await createOrcadRemoteUpdaterController({
    arch: 'x64',
    userDataPath,
    installRoot: join(userDataPath, 'base', 'orcad'),
    getShutdownTrigger: () => null,
    getAppVersion: () => '1.4.300',
    resolveRelease: async () => ({
      available: true,
      release: {
        tag: 'v1.4.301',
        version: '1.4.301',
        assetName: 'orca-server-linux-x64.tar.gz',
        tarballUrl: 'https://example.invalid/orca-server-linux-x64.tar.gz',
        expectedSha256: 'a'.repeat(64)
      }
    }),
    downloadRelease: ({ signal }) =>
      new Promise((_resolve, reject) => {
        events.push('download running')
        signal?.addEventListener('abort', () => {
          events.push('download cancelled')
          reject(signal.reason)
        })
      })
  })
  configureRemoteServerUpdater(updater, 'supervised-headless-serve', false)
  updater.check('runtime', { targetTag: 'v1.4.301' })
  await vi.waitFor(() => expect(updater.getSnapshot('runtime').status.state).toBe('available'))
  updater.download('runtime')
  await vi.waitFor(() => expect(events).toEqual(['download running']))
  return updater
}

describe('a stop that arrives while startup is still finishing', () => {
  it('cancels a download a client already started, before startup resolves, and exits cleanly', async () => {
    const events: string[] = []
    const updater = await serverWithStalledDownload(events)
    // RPC already serves; readiness, and so startup, has not finished.
    const startup = Promise.withResolvers<{ stop: () => Promise<void> }>()
    const exited = Promise.withResolvers<number>()
    const requestShutdown = installOrcadShutdownSignals(
      () => stopOrcadAfterStartup(startup.promise),
      15_000,
      { exit: (code) => exited.resolve(code) }
    )

    requestShutdown('SIGTERM')

    await vi.waitFor(() => expect(events).toEqual(['download running', 'download cancelled']))
    expect(() => updater.download('runtime')).toThrow(/stopping/)
    events.push('startup finished')
    startup.resolve({
      stop: async () => {
        await closeRemoteServerUpdater()
        events.push('runtime stopped')
      }
    })

    await expect(exited.promise).resolves.toBe(0)
    expect(events).toEqual([
      'download running',
      'download cancelled',
      'startup finished',
      'runtime stopped'
    ])
  })
})

describe('a managed stop that is still preparing', () => {
  it('cancels update work and admits none while the preparation is unfinished', async () => {
    const events: string[] = []
    const updater = await serverWithStalledDownload(events)
    const preparation = Promise.withResolvers<void>()
    const exited = Promise.withResolvers<number>()
    const requestShutdown = installOrcadShutdownSignals(
      () => stopOrcadAfterStartup(Promise.resolve({ stop: async () => {} })),
      15_000,
      { exit: (code) => exited.resolve(code) }
    )

    requestShutdown('stop request', undefined, 0, {
      run: () => preparation.promise,
      deadlineMs: 10_000
    })

    await vi.waitFor(() => expect(events).toEqual(['download running', 'download cancelled']))
    expect(() => updater.check('runtime', { targetTag: 'v1.4.301' })).toThrow(/stopping/)
    events.push('preparation finished')
    preparation.resolve()

    await expect(exited.promise).resolves.toBe(0)
  })
})
