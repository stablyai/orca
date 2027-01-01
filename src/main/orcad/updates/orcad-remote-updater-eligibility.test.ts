import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { orcadPendingActivationPath } from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import {
  configureOrcadRemoteUpdaterForLaunch,
  writePendingOrcadActivationIntent
} from './orcad-remote-updater-eligibility'
import {
  closeRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  isRemoteServerUpdaterConfigured,
  resetRemoteServerUpdaterForTests
} from '../../runtime/hosts/management/remote-server-updater'

const roots: string[] = []
beforeEach(resetRemoteServerUpdaterForTests)
afterEach(async () => {
  await closeRemoteServerUpdater()
  resetRemoteServerUpdaterForTests()
  while (roots.length > 0) {
    await rm(roots.pop()!, { recursive: true, force: true })
  }
})

async function basePackage(versionFile: string): Promise<{ installRoot: string; data: string }> {
  const root = await mkdtemp(join(tmpdir(), 'orcad-eligibility-'))
  roots.push(root)
  await mkdir(join(root, 'orca-server', 'bin'), { recursive: true })
  await mkdir(join(root, 'orca-server', 'orcad'))
  await writeFile(join(root, 'orca-server', 'bin', 'orca-ide'), '#!/bin/sh\n')
  await writeFile(join(root, 'orca-server', 'VERSION'), versionFile)
  return { installRoot: join(root, 'orca-server', 'orcad'), data: join(root, 'data') }
}

describe('writePendingOrcadActivationIntent', () => {
  const intent = {
    schemaVersion: 1,
    candidateVersion: '0.1.0+aaaaaaaaaaaa',
    candidateAppVersion: '1.4.301',
    buildHash: '0123456789abcdef',
    fromVersion: '1.4.300',
    requestedAt: '2026-01-01T00:00:00.000Z',
    incumbentPid: 4242
  } as const

  it('publishes nothing when the host stops while the request is being written', async () => {
    const { data } = await basePackage('orca 1.4.300\n')
    const stop = new AbortController()

    const writing = writePendingOrcadActivationIntent(data, intent, stop.signal)
    stop.abort(new Error('This server is stopping.'))

    await expect(writing).rejects.toThrow(/stopping/)
    expect(existsSync(orcadPendingActivationPath(data))).toBe(false)
    await expect(readdir(join(data, '.orca-remote'))).resolves.toEqual([])
  })

  it('withdraws the request when the stop lands after the publish check has answered', async () => {
    const { data } = await basePackage('orca 1.4.300\n')
    let reads = 0
    // Running at the publish check, stopped by the time the rename is done.
    const stop = {
      get aborted(): boolean {
        reads += 1
        return reads > 1
      },
      throwIfAborted(): void {
        if (reads > 1) {
          throw new Error('This server is stopping.')
        }
      }
    }

    await expect(writePendingOrcadActivationIntent(data, intent, stop)).rejects.toThrow(/stopping/)

    await expect(readdir(join(data, '.orca-remote'))).resolves.toEqual([])
  })
})

describe('configureOrcadRemoteUpdaterForLaunch', () => {
  it.each([
    ['x64', 'linux-x64-glibc'],
    ['arm64', 'linux-arm64-glibc']
  ] as const)(
    'enables supervised headless updates and reports remoteUpdateSupport for Linux %s',
    async (arch, target) => {
      const { installRoot, data } = await basePackage(
        `orca 1.4.329\norcad 0.1.0+aaaaaaaaaaaa\nnode 24.22.3\ntarget ${target}\n`
      )
      await mkdir(data, { recursive: true })

      await expect(
        configureOrcadRemoteUpdaterForLaunch(
          { platform: 'linux', arch, supervisorOwned: true, supervised: true, managed: false },
          { userDataPath: data, installRoot, getShutdownTrigger: () => null }
        )
      ).resolves.toBe(true)

      expect(isRemoteServerUpdaterConfigured()).toBe(true)
      const snapshot = await getRemoteServerUpdaterSnapshot('rt_1')
      expect(snapshot.support).toEqual({
        installMode: 'supervised-headless-serve',
        automatic: true,
        reason: 'available',
        distribution: { kind: 'server', arch }
      })
    }
  )

  it('keeps unsupported Linux architectures, non-Linux arm64, and unsupervised Linux arm64 manual-only', async () => {
    const { installRoot, data } = await basePackage(
      'orca 1.4.329\norcad 0.1.0+aaaaaaaaaaaa\nnode 24.22.3\ntarget linux-arm64-glibc\n'
    )
    await mkdir(data, { recursive: true })
    const opts = { userDataPath: data, installRoot, getShutdownTrigger: () => null }

    for (const launch of [
      { platform: 'linux' as const, arch: 'riscv64', supervisorOwned: true, supervised: true },
      { platform: 'linux' as const, arch: 'arm', supervisorOwned: true, supervised: true },
      { platform: 'darwin' as const, arch: 'arm64', supervisorOwned: true, supervised: true }
    ]) {
      resetRemoteServerUpdaterForTests()
      await expect(
        configureOrcadRemoteUpdaterForLaunch({ ...launch, managed: false }, opts)
      ).resolves.toBe(false)
      expect(isRemoteServerUpdaterConfigured()).toBe(false)
      expect((await getRemoteServerUpdaterSnapshot('rt_1')).support).toEqual({
        installMode: 'unsupported-headless-serve',
        automatic: false,
        reason: 'updater-unavailable',
        manualOnly: true
      })
    }

    resetRemoteServerUpdaterForTests()
    await expect(
      configureOrcadRemoteUpdaterForLaunch(
        {
          platform: 'linux',
          arch: 'arm64',
          supervisorOwned: false,
          supervised: false,
          managed: false
        },
        opts
      )
    ).resolves.toBe(false)
    expect(isRemoteServerUpdaterConfigured()).toBe(false)
    expect((await getRemoteServerUpdaterSnapshot('rt_1')).support).toEqual({
      installMode: 'unsupported-headless-serve',
      automatic: false,
      reason: 'manual-service-update-required'
    })
  })
})
