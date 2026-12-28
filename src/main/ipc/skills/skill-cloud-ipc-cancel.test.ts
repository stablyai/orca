import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { SkillBundleInstallResult } from '#shared/skills/installation/skill-bundle-install-contract'
import type { SkillInstallResult } from '#shared/skills/installation/skill-install-contract'
import type {
  SkillCloudDownloadGrant,
  SkillCloudOperation
} from '#shared/skills/sharing/skill-cloud-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-skill-cancel-test', isPackaged: false }
}))

import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerSkillCloudIpcHandlers } from './skill-cloud-ipc-handlers'
import { withSkillIpcRegistrar } from './skill-ipc-main-window'

type Handler = Parameters<IpcHandleRegistrar['handle']>[1]

const DIGEST = 'a'.repeat(64)
const BUNDLE_DIGEST = 'b'.repeat(64)
const ARCHIVE_SHA = 'c'.repeat(64)

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeEvent(): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only reads sender.isDestroyed and sender.send.
  return {
    sender: { isDestroyed: () => false, send: vi.fn() }
  } as unknown as IpcMainInvokeEvent
}

function singleGrant(versionId = 'ver_1'): SkillCloudDownloadGrant {
  return {
    grant: {
      url: 'https://skills.example.invalid/archive.tar.gz',
      expiresAt: '2099-01-01T00:00:00.000Z'
    },
    version: {
      packageId: 'pkg_1',
      versionId,
      name: 'demo-skill',
      description: 'Demo',
      packageDigest: DIGEST,
      archiveSha256: ARCHIVE_SHA,
      compressedBytes: 128,
      createdAt: '2026-01-01T00:00:00.000Z',
      releaseNotes: '',
      manifest: {
        schemaVersion: 1,
        packageId: 'pkg_1',
        versionId,
        name: 'demo-skill',
        description: 'Demo',
        createdAt: '2026-01-01T00:00:00.000Z',
        files: [],
        packageDigest: DIGEST
      }
    }
  }
}

function bundleGrant(versionId = 'ver_1'): SkillCloudDownloadGrant {
  return {
    grant: {
      url: 'https://skills.example.invalid/bundle.tar.gz',
      expiresAt: '2099-01-01T00:00:00.000Z'
    },
    version: {
      packageId: 'pkg_bundle',
      versionId,
      name: 'demo-bundle',
      description: 'Demo bundle',
      packageDigest: BUNDLE_DIGEST,
      archiveSha256: ARCHIVE_SHA,
      compressedBytes: 256,
      createdAt: '2026-01-01T00:00:00.000Z',
      releaseNotes: '',
      manifest: {
        schemaVersion: 1,
        packageId: 'pkg_bundle',
        versionId,
        bundleName: 'demo-bundle',
        description: 'Demo bundle',
        createdAt: '2026-01-01T00:00:00.000Z',
        bundleDigest: BUNDLE_DIGEST,
        skills: [
          {
            id: 'demo-skill',
            name: 'demo-skill',
            description: 'Demo',
            digest: DIGEST,
            files: []
          }
        ]
      }
    }
  }
}

function setupHarness() {
  const handlers = new Map<string, Handler>()
  const shareGrants: {
    gate: ReturnType<typeof deferred<SkillCloudOperation<SkillCloudDownloadGrant>>>
    signal?: AbortSignal
  }[] = []
  const versionGrants: {
    gate: ReturnType<typeof deferred<SkillCloudOperation<SkillCloudDownloadGrant>>>
    signal?: AbortSignal
  }[] = []

  const installSharedSkillRequest = vi.fn(
    async (request: { operationId: string }): Promise<SkillInstallResult> => ({
      operationId: request.operationId,
      status: 'installed',
      name: 'demo-skill',
      packageDigest: DIGEST,
      placements: []
    })
  )
  const installSharedSkillBundleRequest = vi.fn(
    async (request: { operationId: string }): Promise<SkillBundleInstallResult> => ({
      operationId: request.operationId,
      packageId: 'pkg_bundle',
      versionId: 'ver_1',
      bundleDigest: BUNDLE_DIGEST,
      status: 'complete',
      skills: [
        {
          skillId: 'demo-skill',
          name: 'demo-skill',
          digest: DIGEST,
          status: 'installed',
          placements: []
        }
      ]
    })
  )
  const cancelSharedSkillInstall = vi.fn(() => false)

  const runtime = {
    skillInstallDestinationUsesSsh: vi.fn(async () => false),
    createSkillDownloadGrant: vi.fn((_shareId: string, options: { signal?: AbortSignal }) => {
      const gate = deferred<SkillCloudOperation<SkillCloudDownloadGrant>>()
      shareGrants.push({ gate, signal: options.signal })
      return gate.promise
    }),
    createSkillPackageVersionDownloadGrant: vi.fn(
      (_packageId: string, _versionId: string, options: { signal?: AbortSignal }) => {
        const gate = deferred<SkillCloudOperation<SkillCloudDownloadGrant>>()
        versionGrants.push({ gate, signal: options.signal })
        return gate.promise
      }
    ),
    installSharedSkillRequest,
    installSharedSkillBundleRequest,
    cancelSharedSkillInstall
  }

  withSkillIpcRegistrar(
    {
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    },
    () => true,
    () =>
      registerSkillCloudIpcHandlers(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test exercises only cloud install and cancel handlers.
        runtime as unknown as OrcaRuntimeService,
        vi.fn()
      )
  )

  const invoke = (channel: string, payload: unknown) => handlers.get(channel)!(makeEvent(), payload)

  return {
    invoke,
    shareGrants,
    versionGrants,
    installSharedSkillRequest,
    installSharedSkillBundleRequest
  }
}

describe('skill cloud install cancellation during authorization', () => {
  const cases = [
    {
      name: 'share single skill',
      channel: 'skills:installShare',
      grantPool: 'share' as const,
      grant: () => singleGrant(),
      payload: (operationId: string) => ({
        shareId: 'share_1',
        versionId: 'ver_1',
        operationId,
        destination: { scope: 'global' as const }
      }),
      isBundle: false
    },
    {
      name: 'share bundle',
      channel: 'skills:installBundleShare',
      grantPool: 'share' as const,
      grant: () => bundleGrant(),
      payload: (operationId: string) => ({
        shareId: 'share_bundle',
        versionId: 'ver_1',
        operationId,
        selectedSkillIds: ['demo-skill'],
        destination: { scope: 'global' as const }
      }),
      isBundle: true
    },
    {
      name: 'package version single skill',
      channel: 'skills:installPackageVersion',
      grantPool: 'version' as const,
      grant: () => singleGrant(),
      payload: (operationId: string) => ({
        packageId: 'pkg_1',
        versionId: 'ver_1',
        operationId,
        destination: { scope: 'global' as const },
        conflictResolution: 'replace-and-discard-local' as const
      }),
      isBundle: false
    },
    {
      name: 'package version bundle',
      channel: 'skills:installBundlePackageVersion',
      grantPool: 'version' as const,
      grant: () => bundleGrant(),
      payload: (operationId: string) => ({
        packageId: 'pkg_bundle',
        versionId: 'ver_1',
        operationId,
        selectedSkillIds: ['demo-skill'],
        destination: { scope: 'global' as const }
      }),
      isBundle: true
    }
  ]

  it.each(cases)(
    'cancels $name while permission is held, isolates other operations, and allows immediate retry',
    async ({ channel, grantPool, grant, payload, isBundle }) => {
      const harness = setupHarness()
      const pool = grantPool === 'share' ? harness.shareGrants : harness.versionGrants
      const installMock = isBundle
        ? harness.installSharedSkillBundleRequest
        : harness.installSharedSkillRequest

      const first = harness.invoke(channel, payload('op-1'))
      const other = harness.invoke(channel, payload('op-2'))
      await vi.waitFor(() => expect(pool).toHaveLength(2))

      await expect(
        harness.invoke('skills:cancelInstall', { operationId: 'op-1' })
      ).resolves.toEqual({ cancelled: true })
      expect(pool[0].signal?.aborted).toBe(true)
      expect(pool[1].signal?.aborted).toBe(false)

      await expect(harness.invoke(channel, payload('op-2'))).rejects.toThrow(
        'skill-install-operation-in-progress'
      )

      pool[0].gate.resolve({ status: 'ok', value: grant() })
      await expect(first).resolves.toMatchObject({
        status: 'ok',
        value: {
          status: 'cancelled',
          ...(isBundle ? { skills: [{ skillId: 'demo-skill', status: 'cancelled' }] } : {})
        }
      })
      expect(installMock).not.toHaveBeenCalled()

      pool[1].gate.resolve({ status: 'ok', value: grant() })
      await expect(other).resolves.toMatchObject({
        status: 'ok',
        value: { status: isBundle ? 'complete' : 'installed' }
      })
      expect(installMock).toHaveBeenCalledTimes(1)

      const retry = harness.invoke(channel, payload('op-1'))
      await vi.waitFor(() => expect(pool).toHaveLength(3))
      pool[2].gate.resolve({ status: 'ok', value: grant() })
      await expect(retry).resolves.toMatchObject({
        status: 'ok',
        value: { status: isBundle ? 'complete' : 'installed' }
      })
      expect(installMock).toHaveBeenCalledTimes(2)
    }
  )

  it('preserves a committed install result when cancel arrives after handoff', async () => {
    const harness = setupHarness()
    const installGate = deferred<SkillInstallResult>()
    harness.installSharedSkillRequest.mockImplementationOnce(() => installGate.promise)

    const running = harness.invoke('skills:installShare', {
      shareId: 'share_1',
      versionId: 'ver_1',
      operationId: 'op-commit',
      destination: { scope: 'global' }
    })
    await vi.waitFor(() => expect(harness.shareGrants).toHaveLength(1))
    harness.shareGrants[0].gate.resolve({ status: 'ok', value: singleGrant() })
    await vi.waitFor(() => expect(harness.installSharedSkillRequest).toHaveBeenCalledTimes(1))

    await expect(
      harness.invoke('skills:cancelInstall', { operationId: 'op-commit' })
    ).resolves.toEqual({ cancelled: true })
    installGate.resolve({
      operationId: 'op-commit',
      status: 'updated',
      name: 'demo-skill',
      packageDigest: DIGEST,
      placements: []
    })
    await expect(running).resolves.toMatchObject({
      status: 'ok',
      value: { operationId: 'op-commit', status: 'updated' }
    })
  })
})
