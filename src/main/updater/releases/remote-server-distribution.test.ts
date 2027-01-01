import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const { netRequestMock, netFetchMock } = vi.hoisted(() => ({
  netRequestMock: vi.fn(),
  netFetchMock: vi.fn()
}))
vi.mock('electron', () => ({ net: { request: netRequestMock, fetch: netFetchMock } }))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({
    request: netRequestMock,
    fetch: netFetchMock,
    proxySession: () => undefined
  })
}))
vi.mock('./updater-release-api-token', () => ({
  resolveReleaseApiToken: async () => null,
  rejectReleaseApiToken: () => {}
}))

import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY,
  type RemoteServerUpdateDistribution
} from '#shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { enforceRemoteServerUpdaterPolicy } from '../../runtime/environments/connectivity/remote-server-updater-policy-gate'
import {
  resolveRemoteServerReleaseTarget,
  type RemoteServerPolicyContext
} from './remote-server-release-policy'
import { isPinnedInstallAllowedByDelay } from './updater-pinned-remote-target'
import {
  probeRemoteServerTagReadiness,
  type RemoteServerReleaseTarget
} from './updater-release-readiness'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 20)

function makeStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    runtimeId: 'rt_1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    desktopWindowStatus: 'available',
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2,
    appVersion: '2.0.0',
    hostPlatform: 'linux',
    capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY],
    remoteUpdateSupport: {
      installMode: 'interactive',
      automatic: true,
      reason: 'available'
    },
    ...overrides
  }
}

function stubRedirectHead(probed: string[]): void {
  netRequestMock.mockImplementation(({ url }: { url: string }) => {
    probed.push(decodeURIComponent(url.split('/').pop() ?? url))
    const req = Object.assign(new EventEmitter(), {
      abort: () => {},
      end: () => {
        queueMicrotask(() => {
          req.emit('redirect', 302, 'HEAD', `https://objects.githubusercontent.com/asset`)
        })
      }
    })
    return req
  })
}

describe('remote server update distribution', () => {
  const app = (arch: string): RemoteServerUpdateDistribution => ({ kind: 'app', arch })
  const srv = (arch: string): RemoteServerUpdateDistribution => ({ kind: 'server', arch })
  const unknownKindDist: RemoteServerUpdateDistribution = JSON.parse(
    '{"kind":"unknown","arch":"x64"}'
  )
  const unknownWhitespaceDist: RemoteServerUpdateDistribution = JSON.parse(
    '{"kind":"unknown","arch":" "}'
  )
  const malformedDist: RemoteServerUpdateDistribution = JSON.parse('{"kind":123,"arch":"x64"}')

  const rows: [string, RemoteServerReleaseTarget, string[], 'ready' | 'not-ready'][] = [
    [
      'macOS app x64',
      { hostPlatform: 'darwin', installMode: 'interactive', distribution: app('x64') },
      ['latest-mac.yml'],
      'ready'
    ],
    [
      'macOS app arm64 supervised',
      {
        hostPlatform: 'darwin',
        installMode: 'supervised-headless-serve',
        distribution: app('arm64')
      },
      ['latest-mac.yml'],
      'ready'
    ],
    [
      'macOS app no report',
      { hostPlatform: 'darwin', installMode: 'interactive' },
      ['latest-mac.yml'],
      'ready'
    ],
    [
      'Windows app x64',
      { hostPlatform: 'win32', installMode: 'interactive', distribution: app('x64') },
      ['stable.yml'],
      'ready'
    ],
    [
      'Windows app arm64',
      { hostPlatform: 'win32', installMode: 'interactive', distribution: app('arm64') },
      ['stable-arm64.yml'],
      'ready'
    ],
    [
      'Windows app no report',
      { hostPlatform: 'win32', installMode: 'interactive' },
      ['stable.yml', 'stable-arm64.yml'],
      'ready'
    ],
    [
      'Linux AppImage x64',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: app('x64') },
      ['latest-linux.yml'],
      'ready'
    ],
    [
      'Linux AppImage arm64',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: app('arm64') },
      ['latest-linux-arm64.yml'],
      'ready'
    ],
    [
      'Linux AppImage no report',
      { hostPlatform: 'linux', installMode: 'interactive' },
      ['latest-linux.yml', 'latest-linux-arm64.yml'],
      'ready'
    ],
    [
      'Standalone orcad x64',
      {
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        distribution: srv('x64')
      },
      ['orca-server-sha256sums.txt'],
      'ready'
    ],
    [
      'Standalone orcad arm64',
      {
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        distribution: srv('arm64')
      },
      ['orca-server-sha256sums.txt'],
      'ready'
    ],
    [
      'Standalone orcad no report',
      { hostPlatform: 'linux', installMode: 'supervised-headless-serve' },
      ['orca-server-sha256sums.txt'],
      'ready'
    ],
    [
      'Unsupported explicit win32 ia32 app',
      { hostPlatform: 'win32', installMode: 'interactive', distribution: app('ia32') },
      [],
      'not-ready'
    ],
    [
      'Unsupported explicit freebsd x64 app',
      { hostPlatform: 'freebsd', installMode: 'interactive', distribution: app('x64') },
      [],
      'not-ready'
    ],
    [
      'Unsupported explicit linux arm32 app',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: app('arm') },
      [],
      'not-ready'
    ],
    [
      'Unsupported explicit non-linux server (darwin arm64)',
      {
        hostPlatform: 'darwin',
        installMode: 'supervised-headless-serve',
        distribution: srv('arm64')
      },
      [],
      'not-ready'
    ],
    [
      'Unsupported explicit non-linux server (win32 x64)',
      { hostPlatform: 'win32', installMode: 'supervised-headless-serve', distribution: srv('x64') },
      [],
      'not-ready'
    ],
    [
      'Legacy system outside macOS/Windows/Linux (no distribution)',
      { hostPlatform: 'freebsd', installMode: 'interactive' },
      [],
      'ready'
    ],
    [
      'Unknown explicit distribution kind fails closed',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: unknownKindDist },
      [],
      'not-ready'
    ],
    [
      'Unknown explicit distribution kind with whitespace arch fails closed',
      {
        hostPlatform: 'linux',
        installMode: 'supervised-headless-serve',
        distribution: unknownWhitespaceDist
      },
      [],
      'not-ready'
    ],
    [
      'Malformed distribution shape falls back to main',
      { hostPlatform: 'linux', installMode: 'interactive', distribution: malformedDist },
      ['latest-linux.yml', 'latest-linux-arm64.yml'],
      'ready'
    ]
  ]

  it('probes only published release asset(s) per host type and rejects unsupported explicit distributions with zero requests', async () => {
    const verifyModuleUrl = pathToFileURL(
      resolve(
        process.cwd(),
        'config/scripts/release/publication/verify-release-required-assets.mjs'
      )
    ).href
    const verifyMod: unknown = await import(verifyModuleUrl)
    if (
      typeof verifyMod !== 'object' ||
      verifyMod === null ||
      !('getRequiredReleaseAssetNames' in verifyMod) ||
      typeof verifyMod.getRequiredReleaseAssetNames !== 'function'
    ) {
      throw new Error('getRequiredReleaseAssetNames export missing')
    }
    const releaseWorkflow = readFileSync(
      resolve(process.cwd(), '.github/workflows/release-cut.yml'),
      'utf8'
    )
    expect(releaseWorkflow).toContain('orca-server-sha256sums.txt')
    const publishedAssets = new Set<unknown>([
      ...verifyMod.getRequiredReleaseAssetNames('v2.1.0'),
      'orca-server-sha256sums.txt'
    ])

    for (const [index, [name, target, expectedAssets, expectedReadiness]] of rows.entries()) {
      const assets: string[] = []
      stubRedirectHead(assets)
      try {
        const result = await probeRemoteServerTagReadiness(`v2.1.${index}`, target)
        expect(assets, name).toEqual(expectedAssets)
        expect(result.readiness, name).toBe(expectedReadiness)
        for (const asset of assets) {
          expect(publishedAssets.has(asset), `${name}: ${asset}`).toBe(true)
        }
      } finally {
        netRequestMock.mockReset()
      }
    }
  })

  it('uses server checksums when server kind advertises both update capabilities, and returns releaseNotReady for no-build CPUs only when a newer release exists', async () => {
    const policyContext: RemoteServerPolicyContext = {
      emergencyFloor: null,
      memberChannel: null,
      getUpdateDelayDays: () => 0
    }

    let serverRequiredAsset: string | undefined
    const serverProbed: string[] = []
    stubRedirectHead(serverProbed)
    try {
      const serverDecision = await enforceRemoteServerUpdaterPolicy({
        method: 'updater.check',
        params: {},
        runtimeId: 'rt_server',
        getPolicyContext: () => policyContext,
        getHostStatus: async () =>
          makeStatus({
            runtimeId: 'rt_server',
            capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY],
            remoteUpdateSupport: {
              installMode: 'interactive',
              automatic: true,
              reason: 'available',
              distribution: { kind: 'server', arch: 'x64' }
            }
          }),
        deps: {
          fetchReleaseTags: async (_cur, _max, opts) => {
            serverRequiredAsset = opts?.requiredAsset
            const status = await opts?.probeManifestStatus?.('v2.2.0')
            return { tags: status?.readiness === 'ready' ? ['v2.2.0'] : [], state: 'ready' }
          }
        }
      })
      expect(serverRequiredAsset).toBe('orca-server-sha256sums.txt')
      expect(serverProbed).toEqual(['orca-server-sha256sums.txt'])
      expect(serverDecision).toEqual({
        kind: 'forward',
        params: { targetTag: 'v2.2.0' },
        validatedRuntimeId: 'rt_server'
      })
    } finally {
      netRequestMock.mockReset()
    }

    const armHostStatus = makeStatus({
      runtimeId: 'rt_arm',
      hostPlatform: 'linux',
      remoteUpdateSupport: {
        installMode: 'interactive',
        automatic: true,
        reason: 'available',
        distribution: { kind: 'app', arch: 'arm' }
      }
    })
    const newerDecision = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_arm',
      getPolicyContext: () => policyContext,
      getHostStatus: async () => armHostStatus,
      deps: {
        fetchReleaseTags: async (_cur, _max, opts) => {
          const status = await opts?.probeManifestStatus?.('v2.2.0')
          return { tags: [], state: status?.readiness === 'not-ready' ? 'not-ready' : 'ready' }
        }
      }
    })
    expect(netRequestMock).not.toHaveBeenCalled()
    expect(newerDecision).toMatchObject({
      kind: 'respond',
      response: {
        ok: true,
        result: { status: { state: 'error', messageCode: 'releaseNotReady' } }
      }
    })

    const currentDecision = await enforceRemoteServerUpdaterPolicy({
      method: 'updater.check',
      params: {},
      runtimeId: 'rt_arm',
      getPolicyContext: () => policyContext,
      getHostStatus: async () => armHostStatus,
      deps: {
        fetchReleaseTags: async () => ({
          tags: [],
          state: 'no-newer',
          hadChannelCandidates: true
        })
      }
    })
    expect(netRequestMock).not.toHaveBeenCalled()
    expect(currentDecision).toMatchObject({
      kind: 'respond',
      response: { ok: true, result: { status: { state: 'not-available' } } }
    })
  })

  it('finds an aged Linux arm64-only release from REST history on a Linux x64 desktop and shares one history walk across mixed Mac fleets', async () => {
    const atomXml = `<?xml version="1.0" encoding="UTF-8"?><feed><entry><id>tag:github.com,2008:Repository/1/v2.0.5</id><updated>${new Date(NOW - DAY_MS).toISOString()}</updated></entry></feed>`
    const agedPublishedAt = new Date(NOW - 10 * DAY_MS).toISOString()
    let restCalls = 0

    netFetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/releases.atom')) {
        return new Response(atomXml, { status: 200 })
      }
      if (url.includes('/repos/stablyai/orca/releases?')) {
        restCalls += 1
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v2.0.1',
              draft: false,
              published_at: agedPublishedAt,
              assets: [{ name: 'latest-linux-arm64.yml' }, { name: 'latest-mac.yml' }]
            }
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('', { status: 404 })
    })

    const probed: string[] = []
    stubRedirectHead(probed)
    try {
      const teamPolicy = { orgIds: ['org'], updateDelayDays: 7 }
      const policyContext: RemoteServerPolicyContext = {
        teamPolicy,
        emergencyFloor: null,
        memberChannel: null,
        getUpdateDelayDays: () => 0
      }

      const arm64Target = {
        currentVersion: '2.0.0',
        hostPlatform: 'linux' as const,
        installMode: 'interactive' as const,
        distribution: { kind: 'app' as const, arch: 'arm64' }
      }
      const resolved = await resolveRemoteServerReleaseTarget(arm64Target, {}, policyContext, {
        now: () => NOW
      })
      expect(resolved).toMatchObject({ kind: 'target', targetTag: 'v2.0.1' })
      expect(probed).toEqual(['latest-linux-arm64.yml'])

      const installAllowed = await isPinnedInstallAllowedByDelay({
        currentVersion: '2.0.0',
        expectedVersion: '2.0.1',
        hostPlatform: 'linux',
        installMode: 'interactive',
        distribution: { kind: 'app', arch: 'arm64' },
        team: teamPolicy,
        memberChannel: null,
        getUpdateDelayDays: () => 0,
        now: () => NOW
      })
      expect(installAllowed).toBe(true)

      restCalls = 0
      const macIntel = await resolveRemoteServerReleaseTarget(
        {
          currentVersion: '2.0.0',
          hostPlatform: 'darwin',
          installMode: 'interactive',
          distribution: { kind: 'app', arch: 'x64' }
        },
        {},
        policyContext,
        { now: () => NOW }
      )
      const macArm = await resolveRemoteServerReleaseTarget(
        {
          currentVersion: '2.0.0',
          hostPlatform: 'darwin',
          installMode: 'interactive',
          distribution: { kind: 'app', arch: 'arm64' }
        },
        {},
        policyContext,
        { now: () => NOW }
      )
      expect(macIntel).toMatchObject({ kind: 'target', targetTag: 'v2.0.1' })
      expect(macArm).toMatchObject({ kind: 'target', targetTag: 'v2.0.1' })
      expect(restCalls).toBe(1)
    } finally {
      netFetchMock.mockReset()
      netRequestMock.mockReset()
    }
  })
})
