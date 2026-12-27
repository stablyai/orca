import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setInstalledBunAotRuntimePath } from '#shared/runtime/desktop-bun-aot-runtime'
import { bunAotRuntimeBundledPath, canDownloadBunAotRuntime } from './bun-aot-runtime-download'
import { BunAotRuntimeManager } from './bun-aot-runtime-manager'

// Guards STA-29535 (#71193): read-only getStatus() must not publish to subscribers
// (avoiding all-window progress broadcasts and CLI marker disk writes/removes).
const tempDirs: string[] = []

afterEach(async () => {
  setInstalledBunAotRuntimePath(null)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

it('publishes zero subscriber notifications on read-only getStatus() calls', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-status-perf-'))
  tempDirs.push(userDataPath)
  const appVersion = '1.4.311'
  const resourcesPath = join(userDataPath, 'resources')
  const missingState = canDownloadBunAotRuntime() ? 'not-installed' : 'unsupported'

  const managerNotInstalled = new BunAotRuntimeManager(userDataPath, appVersion, { resourcesPath })
  const subscriberA = vi.fn()
  managerNotInstalled.subscribe(subscriberA)

  const firstMissing = await managerNotInstalled.getStatus()
  const secondMissing = await managerNotInstalled.getStatus()
  expect(firstMissing.state).toBe(missingState)
  expect(secondMissing.state).toBe(missingState)
  expect(subscriberA).toHaveBeenCalledTimes(0)

  const installPath = bunAotRuntimeBundledPath(resourcesPath)!
  await mkdir(dirname(installPath), { recursive: true })
  await writeFile(installPath, '#!/bin/sh\n', { mode: 0o755 })
  await writeFile(`${installPath}.libsqlite3.dylib`, '')
  setInstalledBunAotRuntimePath(installPath)

  const managerReady = new BunAotRuntimeManager(userDataPath, appVersion, { resourcesPath })
  const subscriberB = vi.fn()
  managerReady.subscribe(subscriberB)

  const firstReady = await managerReady.getStatus()
  const secondReady = await managerReady.getStatus()
  expect(firstReady.state).toBe('ready')
  expect(secondReady.state).toBe('ready')
  expect(subscriberB).toHaveBeenCalledTimes(0)

  // A prior read-only getStatus() must not mask a subsequent install() publication when
  // boot started without installedPath (e.g. boot self-heal discovering an on-disk binary).
  setInstalledBunAotRuntimePath(null)
  const managerSelfHeal = new BunAotRuntimeManager(userDataPath, appVersion, { resourcesPath })
  const subscriberC = vi.fn()
  managerSelfHeal.subscribe(subscriberC)

  expect((await managerSelfHeal.getStatus()).state).toBe('ready')
  expect(subscriberC).toHaveBeenCalledTimes(0)
  expect((await managerSelfHeal.install()).state).toBe('ready')
  expect(subscriberC).toHaveBeenCalledTimes(1)
  expect((await managerSelfHeal.install()).state).toBe('ready')
  expect(subscriberC).toHaveBeenCalledTimes(1)
})
