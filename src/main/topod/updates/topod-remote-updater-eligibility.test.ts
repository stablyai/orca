import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { topodPendingActivationPath } from '../../../shared/remote-runtime/serve-supervisor/topod-supervised-update-handoff'
import {
  classifyStandaloneTopodInstall,
  configureTopodRemoteUpdaterForLaunch,
  topodRemoteUpdaterLaunchArch,
  writePendingTopodActivationIntent
} from './topod-remote-updater-eligibility'
import {
  getRemoteServerUpdaterSnapshot,
  resetRemoteServerUpdaterForTests
} from '../../runtime/hosts/management/remote-server-updater'

const roots: string[] = []
beforeEach(resetRemoteServerUpdaterForTests)
afterEach(async () => {
  resetRemoteServerUpdaterForTests()
  while (roots.length > 0) {
    await rm(roots.pop()!, { recursive: true, force: true })
  }
})

async function basePackage(versionFile: string): Promise<{ installRoot: string; data: string }> {
  const root = await mkdtemp(join(tmpdir(), 'topod-eligibility-'))
  roots.push(root)
  await mkdir(join(root, 'topo-server', 'bin'), { recursive: true })
  await mkdir(join(root, 'topo-server', 'topod'))
  await writeFile(join(root, 'topo-server', 'bin', 'topo-ide'), '#!/bin/sh\n')
  await writeFile(join(root, 'topo-server', 'VERSION'), versionFile)
  return { installRoot: join(root, 'topo-server', 'topod'), data: join(root, 'data') }
}

describe('classifyStandaloneTopodInstall', () => {
  const identity = 'topo 1.4.300\ntopod 0.1.0+aaaaaaaaaaaa\ntarget linux-x64-glibc\n'

  it('tells a Node package, a Bun package and an unreadable manifest apart', async () => {
    const node = await basePackage(`${identity}node 24.1.0\n`)
    const bun = await basePackage(`${identity}runtime standalone-bun\n`)
    const invalid = await basePackage(`${identity}runtime something-else\n`)

    await expect(classifyStandaloneTopodInstall(node.installRoot, node.data)).resolves.toBe(
      'node-tarball'
    )
    await expect(classifyStandaloneTopodInstall(bun.installRoot, bun.data)).resolves.toBe(
      'standalone-bun'
    )
    await expect(classifyStandaloneTopodInstall(invalid.installRoot, invalid.data)).resolves.toBe(
      'none'
    )
  })

  it('recognizes a slot only once this profile has activated or journaled it', async () => {
    const { data } = await basePackage(identity)
    const slot = join(data, '.topo-remote', 'topod-0.1.0+bbbbbbbbbbbb')
    await mkdir(slot, { recursive: true })

    await expect(classifyStandaloneTopodInstall(slot, data)).resolves.toBe('none')
    await writeFile(join(data, '.topo-remote', 'topod-active.json'), '{}')
    await expect(classifyStandaloneTopodInstall(slot, data)).resolves.toBe('activated-slot')

    // The server sees its own root with links resolved while the data root keeps its configured spelling.
    const alias = join(data, '..', 'data-alias')
    await symlink(data, alias, 'junction')
    await expect(classifyStandaloneTopodInstall(await realpath(slot), alias)).resolves.toBe(
      'activated-slot'
    )
  })
})

describe('topodRemoteUpdaterLaunchArch', () => {
  it('allows supervised Linux x64 launches and gates arm64 off', () => {
    expect(
      topodRemoteUpdaterLaunchArch({
        platform: 'linux',
        arch: 'x64',
        supervisorOwned: true,
        managed: false,
        appImage: false
      })
    ).toBe('x64')
    expect(
      topodRemoteUpdaterLaunchArch({
        platform: 'linux',
        arch: 'arm64',
        supervisorOwned: true,
        managed: false,
        appImage: false
      })
    ).toBeNull()
  })

  it('marks supervised-but-ineligible standalone launches as manualOnly without system-package copy', async () => {
    const { installRoot, data } = await basePackage('topo 1.4.300\n')
    await configureTopodRemoteUpdaterForLaunch(
      {
        platform: 'linux',
        arch: 'arm64',
        supervisorOwned: false,
        supervised: true,
        managed: false,
        appImage: false
      },
      { userDataPath: data, installRoot, getShutdownTrigger: () => null }
    )
    expect((await getRemoteServerUpdaterSnapshot('rt-1')).support).toEqual({
      installMode: 'unsupported-headless-serve',
      automatic: false,
      reason: 'updater-unavailable',
      manualOnly: true
    })

    await configureTopodRemoteUpdaterForLaunch(
      {
        platform: 'linux',
        arch: 'x64',
        supervisorOwned: false,
        supervised: false,
        managed: false,
        appImage: false
      },
      { userDataPath: data, installRoot, getShutdownTrigger: () => null }
    )
    expect((await getRemoteServerUpdaterSnapshot('rt-2')).support).toEqual({
      installMode: 'unsupported-headless-serve',
      automatic: false,
      reason: 'manual-service-update-required'
    })
  })
})

describe('writePendingTopodActivationIntent', () => {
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
    const { data } = await basePackage('topo 1.4.300\n')
    const stop = new AbortController()

    const writing = writePendingTopodActivationIntent(data, intent, stop.signal)
    stop.abort(new Error('This server is stopping.'))

    await expect(writing).rejects.toThrow(/stopping/)
    expect(existsSync(topodPendingActivationPath(data))).toBe(false)
    await expect(readdir(join(data, '.topo-remote'))).resolves.toEqual([])
  })

  it('withdraws the request when the stop lands after the publish check has answered', async () => {
    const { data } = await basePackage('topo 1.4.300\n')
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

    await expect(writePendingTopodActivationIntent(data, intent, stop)).rejects.toThrow(/stopping/)

    await expect(readdir(join(data, '.topo-remote'))).resolves.toEqual([])
  })

  it('publishes the whole request when nothing stops it', async () => {
    const { data } = await basePackage('topo 1.4.300\n')

    await writePendingTopodActivationIntent(data, intent, new AbortController().signal)

    expect(JSON.parse(await readFile(topodPendingActivationPath(data), 'utf8'))).toEqual({
      schemaVersion: 1,
      candidateVersion: '0.1.0+aaaaaaaaaaaa',
      candidateAppVersion: '1.4.301',
      buildHash: '0123456789abcdef',
      fromVersion: '1.4.300',
      requestedAt: '2026-01-01T00:00:00.000Z',
      incumbentPid: 4242
    })
  })
})
