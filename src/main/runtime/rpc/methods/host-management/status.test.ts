import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteServerUpdaterSnapshot } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import type { RpcContext } from '../../core'
import { configureRemoteServerUpdater } from '../../../hosts/management/remote-server-updater'
import { STATUS_METHODS } from './status'

const statusGet = STATUS_METHODS.find((method) => method.name === 'status.get')!

const unused = (): never => {
  throw new Error('unused')
}

function resetUpdater(): void {
  configureRemoteServerUpdater(
    {
      getSnapshot: (runtimeId) => ({
        appVersion: process.env.ORCA_APP_VERSION ?? '0.0.0-dev',
        runtimeId,
        support: {
          installMode: 'unsupported-headless-serve',
          automatic: false,
          reason: 'updater-unavailable'
        },
        status: { state: 'idle' }
      }),
      check: unused,
      download: unused,
      install: unused
    },
    'unsupported-headless-serve',
    false
  )
}

function makeContext(callerScope?: RpcCallerScope): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get reads only runtime metadata hooks and caller scope.
  return {
    runtime: {
      getRuntimeId: () => 'rt_test',
      getGraphStatus: () => 'ready',
      machineNameReady: async () => undefined,
      getStatus: () => ({
        runtimeId: 'rt_test',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        liveTabCount: 0,
        liveLeafCount: 0
      })
    },
    callerScope
  } as unknown as RpcContext
}

afterEach(() => {
  vi.restoreAllMocks()
  resetUpdater()
})

describe('status.get updateStatus projection', () => {
  it('returns updateStatus for a configured desktop updater', async () => {
    const snapshot: RemoteServerUpdaterSnapshot = {
      appVersion: '1.4.287',
      runtimeId: 'rt_test',
      support: { installMode: 'interactive', automatic: true, reason: 'available' },
      status: { state: 'downloaded', version: '1.4.290' }
    }
    configureRemoteServerUpdater(
      {
        getSnapshot: () => snapshot,
        check: unused,
        download: unused,
        install: unused
      },
      'interactive',
      true
    )

    const result = await statusGet.handler({}, makeContext({ kind: 'owner' }))
    expect(result).toMatchObject({
      appVersion: '1.4.287',
      remoteUpdateSupport: snapshot.support,
      updateStatus: { state: 'downloaded', version: '1.4.290' }
    })
  })

  it('omits updateStatus on an unconfigured headless server (orcad)', async () => {
    configureRemoteServerUpdater(
      {
        getSnapshot: (runtimeId) => ({
          appVersion: '1.4.287',
          runtimeId,
          support: {
            installMode: 'supervised-headless-serve',
            automatic: true,
            reason: 'available'
          },
          status: { state: 'idle' }
        }),
        check: unused,
        download: unused,
        install: unused
      },
      'supervised-headless-serve',
      false
    )

    const result = await statusGet.handler({}, makeContext({ kind: 'owner' }))
    expect(result).toMatchObject({
      appVersion: '1.4.287',
      remoteUpdateSupport: {
        installMode: 'supervised-headless-serve',
        automatic: true,
        reason: 'available'
      }
    })
    expect(result).not.toHaveProperty('updateStatus')
  })

  it('omits updateStatus when the updater falls back to updater-unavailable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    configureRemoteServerUpdater(
      {
        getSnapshot: () => {
          throw new Error('Cannot load updater service')
        },
        check: unused,
        download: unused,
        install: unused
      },
      'interactive',
      true
    )

    const result = await statusGet.handler({}, makeContext({ kind: 'owner' }))
    expect(result).toMatchObject({
      remoteUpdateSupport: {
        installMode: 'interactive',
        automatic: false,
        reason: 'updater-unavailable'
      }
    })
    expect(result).not.toHaveProperty('updateStatus')
  })

  it('omits updateStatus and remoteUpdateSupport for a workspace teammate caller', async () => {
    configureRemoteServerUpdater(
      {
        getSnapshot: (runtimeId) => ({
          appVersion: '1.4.287',
          runtimeId,
          support: { installMode: 'interactive', automatic: true, reason: 'available' },
          status: { state: 'downloaded', version: '1.4.290' }
        }),
        check: unused,
        download: unused,
        install: unused
      },
      'interactive',
      true
    )

    const teammateScope: RpcCallerScope = {
      kind: 'bot-share',
      botId: 'bot-shared',
      accountId: 'acct-alice',
      workspaceTier: true
    }
    const result = await statusGet.handler({}, makeContext(teammateScope))
    expect(result).toMatchObject({ appVersion: '1.4.287' })
    expect(result).not.toHaveProperty('remoteUpdateSupport')
    expect(result).not.toHaveProperty('updateStatus')
  })
})
