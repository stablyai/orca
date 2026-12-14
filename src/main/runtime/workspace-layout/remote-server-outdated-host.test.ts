import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import { splitWorkspaceLayoutPort } from '../window-ownership/runtime-split-workspace-layout'
import { WindowOwnershipService } from '../window-ownership/window-ownership'
import {
  RemoteServerLayoutManager,
  type RemoteServerLayoutTransport
} from './remote-server-layout-client'

const ENV = 'env-outdated'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WS = 'repo::/srv/ws'
const CURRENT = [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]

function status(
  capabilities: readonly string[],
  verification: RuntimeHostStatusSnapshot['verification'] = 'verified'
): RuntimeHostStatusSnapshot {
  return {
    environmentId: ENV,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification,
    transport: 'ready',
    status: {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [...capabilities]
    }
  }
}

function managerFor(snapshot: RuntimeHostStatusSnapshot): RemoteServerLayoutManager {
  const transport: RemoteServerLayoutTransport = {
    getInitialStatuses: () => [snapshot],
    getStatus: (id) => (id === ENV ? snapshot : null),
    onStatusChanged: () => () => {},
    subscribeLayout: async () => ({ close: () => {} }),
    applyLayout: async () => null
  }
  const manager = new RemoteServerLayoutManager(() => ({ kind: 'none' }))
  manager.attachTransport(transport)
  return manager
}

/** Shipped builds give main no paired-server rows, so the catalog misses every remote workspace. */
function ownershipFor(manager: RemoteServerLayoutManager): WindowOwnershipService {
  const service = new WindowOwnershipService({})
  service.setPorts({
    layout: {
      publishOwnerChange: () => {},
      ...splitWorkspaceLayoutPort({
        ownership: service,
        sessionHostOf: () => LOCAL_EXECUTION_HOST_ID,
        readPartition: () => null,
        remoteLayouts: () => manager,
        resolveWorkspace: (key) => workspaceIdentityOf(HOST_ID, key),
        apply: async () => ({ ok: false, code: 'workspace_not_found' })
      })
    }
  })
  return service
}

describe('window moves on a paired server without layout.remoteClient.v1', () => {
  it('calls only a verified server that lacks the capability outdated', () => {
    expect(managerFor(status([LAYOUT_INTENTS_RUNTIME_CAPABILITY])).isOutdatedHost(HOST_ID)).toBe(
      true
    )
    expect(managerFor(status(CURRENT)).isOutdatedHost(HOST_ID)).toBe(false)
    // Not yet verified: an unreachable or still-connecting server may be current.
    expect(managerFor(status([], 'checking')).isOutdatedHost(HOST_ID)).toBe(false)
    const outdated = managerFor(status([]))
    expect(outdated.isOutdatedHost(LOCAL_EXECUTION_HOST_ID)).toBe(false)
    expect(outdated.isOutdatedHost(toSshExecutionHostId('box'))).toBe(false)
    expect(outdated.isOutdatedHost(toRuntimeExecutionHostId('other-env'))).toBe(false)
  })

  it('refuses a tab, group and workspace move with host_outdated instead of item_not_found', async () => {
    const service = ownershipFor(managerFor(status([LAYOUT_INTENTS_RUNTIME_CAPABILITY])))
    const opts = { cause: 'user' } as const
    const refused = { ok: false, code: 'host_outdated' }

    expect(
      await service.groups.claimTab(
        { kind: 'tab', hostId: HOST_ID, workspaceKey: WS, tabId: 'tab-1' },
        'new-window',
        opts
      )
    ).toEqual(refused)
    expect(
      await service.claim(
        { kind: 'group', hostId: HOST_ID, workspaceKey: WS, groupId: 'g-1' },
        'new-window',
        opts
      )
    ).toEqual(refused)
    expect(
      await service.claim({ kind: 'workspace', hostId: HOST_ID, workspaceKey: WS }, 'new-window', {
        cause: 'user'
      })
    ).toEqual(refused)
  })

  it('keeps item_not_found for a current server and for this computer', async () => {
    const service = ownershipFor(managerFor(status(CURRENT)))
    const opts = { cause: 'user' } as const
    const gone = { ok: false, code: 'item_not_found' }

    expect(
      await service.groups.claimTab(
        { kind: 'tab', hostId: HOST_ID, workspaceKey: WS, tabId: 'tab-1' },
        'new-window',
        opts
      )
    ).toEqual(gone)
    expect(
      await service.claim(
        { kind: 'workspace', hostId: HOST_ID, workspaceKey: WS },
        'new-window',
        opts
      )
    ).toEqual(gone)
    expect(
      await service.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS },
        'new-window',
        opts
      )
    ).toEqual(gone)
  })
})
