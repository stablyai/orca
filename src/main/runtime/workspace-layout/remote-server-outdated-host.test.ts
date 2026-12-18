import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { folderWorkspaceRepoId } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import type { LoadedWorkspaceLayoutRead } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import { splitWorkspaceLayoutPort } from '../window-ownership/runtime-split-workspace-layout'
import { WindowOwnershipService } from '../window-ownership/window-ownership'
import {
  createNoopWindowOwnershipPorts,
  validateWindowClaimRequest
} from '../window-ownership/window-ownership-validation'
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

const MIRRORED_PARTITION: LoadedWorkspaceLayoutRead = {
  layout: { hostId: HOST_ID, workspaces: { [WS]: { worktreeId: WS, groups: [], tabs: [] } } },
  desktopView: {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    groups: {},
    lastFocusedAt: {},
    panes: {},
    editorDrafts: {}
  },
  facts: { tabLabels: {}, terminalRows: {}, scrollback: {}, browserTabs: {} }
}

/** `mirrored`: main holds a legacy mirror of the workspace's layout, without the requested tab or group. */
function ownershipFor(
  manager: RemoteServerLayoutManager,
  mirrored = false
): WindowOwnershipService {
  const service = new WindowOwnershipService({})
  service.setPorts({
    layout: {
      publishOwnerChange: () => {},
      isOutdatedHost: manager.isOutdatedHost,
      ...splitWorkspaceLayoutPort({
        ownership: service,
        sessionHostOf: () => LOCAL_EXECUTION_HOST_ID,
        readPartition: () => (mirrored ? MIRRORED_PARTITION : null),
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

  it.each([
    ['no layout', false],
    ['a mirrored layout missing the item', true]
  ])(
    'refuses a tab and group move with host_outdated when main has %s',
    async (_name, mirrored) => {
      const service = ownershipFor(
        managerFor(status([LAYOUT_INTENTS_RUNTIME_CAPABILITY])),
        mirrored
      )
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
    }
  )

  it('keeps item_not_found for a tab on a current server', async () => {
    const service = ownershipFor(managerFor(status(CURRENT)))
    expect(
      await service.groups.claimTab(
        { kind: 'tab', hostId: HOST_ID, workspaceKey: WS, tabId: 'tab-1' },
        'new-window',
        { cause: 'user' }
      )
    ).toEqual({ ok: false, code: 'item_not_found' })
  })
})

describe('a workspace window claim main has no catalog row for', () => {
  // The noop catalog misses every workspace, as main does for a paired workspace it holds no row or layout for.
  const ports = createNoopWindowOwnershipPorts()
  const validate = (hostId: ExecutionHostId, lookup = ports) =>
    validateWindowClaimRequest(
      new Map(),
      lookup,
      { kind: 'workspace', hostId, workspaceKey: WS },
      'new-window'
    )

  it('is accepted on a paired server, as a bot claim is', () => {
    expect(validate(HOST_ID)).toEqual({
      ok: true,
      claim: { kind: 'workspace', hostId: HOST_ID, workspaceKey: WS }
    })
  })

  it('still honors a row main does hold: archived stays refused, instance id is stamped', () => {
    const withRow = (row: { isArchived: boolean; instanceId?: string }) => ({
      ...ports,
      catalog: {
        ...ports.catalog,
        findWorkspaceRow: () => ({ exists: true, isFloating: false, ...row })
      }
    })
    expect(validate(HOST_ID, withRow({ isArchived: true }))).toEqual({
      ok: false,
      code: 'workspace_archived'
    })
    expect(validate(HOST_ID, withRow({ isArchived: false, instanceId: 'inst-1' }))).toEqual({
      ok: true,
      claim: { kind: 'workspace', hostId: HOST_ID, workspaceKey: WS, instanceId: 'inst-1' }
    })
  })

  it('is still refused on this computer, an SSH host, and for hosts that are not one', () => {
    const gone = { ok: false, code: 'item_not_found' }
    expect(validate(LOCAL_EXECUTION_HOST_ID)).toEqual(gone)
    expect(validate(toSshExecutionHostId('box'))).toEqual(gone)
    expect(validate(UNRESOLVED_OWNER_HOST_ID)).toEqual(gone)
  })
})

describe('a project window claim main has no catalog entry for', () => {
  const ports = createNoopWindowOwnershipPorts()
  const validate = (hostId: ExecutionHostId, repoId = 'repo-1') =>
    validateWindowClaimRequest(new Map(), ports, { kind: 'project', hostId, repoId }, 'new-window')

  it('is accepted on a paired server, as bot and workspace claims are', () => {
    expect(validate(HOST_ID)).toEqual({
      ok: true,
      claim: { kind: 'project', hostId: HOST_ID, repoId: 'repo-1' }
    })
  })

  it('still allows opening via listMoveDestinations on a paired server without a catalog hit', () => {
    const service = new WindowOwnershipService({})
    expect(
      service.listMoveDestinations({ kind: 'project', hostId: HOST_ID, repoId: 'repo-1' })
        .canOpenInNewWindow
    ).toBe(true)
  })

  it('still refuses folder projects, this computer, SSH hosts, and unresolved hosts', () => {
    const gone = { ok: false, code: 'item_not_found' }
    expect(validate(HOST_ID, folderWorkspaceRepoId('group-1'))).toEqual({
      ok: false,
      code: 'folder_project_unsupported'
    })
    expect(validate(LOCAL_EXECUTION_HOST_ID)).toEqual(gone)
    expect(validate(toSshExecutionHostId('box'))).toEqual(gone)
    expect(validate(UNRESOLVED_OWNER_HOST_ID)).toEqual(gone)
  })
})
