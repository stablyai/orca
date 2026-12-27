import { describe, expect, it } from 'vitest'
import { worktreeWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  getMobileWorkspaceLineageChildren,
  type MobileLineageRow
} from '../worktree/agent-lineage/mobile-workspace-lineage'
import { getWorktreeRowIdentity } from '../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { withWslHostAgents } from './home-wsl-host-agents'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'

type RowFields = Partial<
  Omit<
    MobileLineageRow & Worktree,
    | 'worktreeId'
    | 'repoId'
    | 'repo'
    | 'branch'
    | 'displayName'
    | 'path'
    | 'liveTerminalCount'
    | 'hasAttachedPty'
    | 'unread'
    | 'isPinned'
    | 'linkedPR'
  >
>

function row(worktreeId: string, fields: RowFields = {}): Worktree {
  return {
    worktreeId,
    repoId: 'repo',
    repo: 'repo',
    branch: 'main',
    displayName: worktreeId,
    path: `/workspaces/${worktreeId}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...fields
  }
}

const scope = (id: string) => `${id}\u0000computer-a`

describe('Home cross-store workspace lineage', () => {
  it('keeps a relayed WSL installation identity with its rows', () => {
    const info: Readonly<Record<string, HostWorktreeInfo>> = {
      desktop: {
        hostId: 'desktop',
        totalWorktrees: 1,
        activeCount: 0,
        agents: [],
        rows: [row('parent')]
      }
    }
    const host: MobileRelayHost = {
      hostId: 'runtime:server',
      label: 'Server',
      health: 'available',
      relay: 'ready',
      rowChanges: true,
      installationId: 'server-install',
      wsl: { distro: 'Ubuntu' }
    }

    const merged = withWslHostAgents(
      info,
      [{ desktopHostId: 'desktop', host }],
      [[row('child', { hostId: host.hostId })]]
    )

    expect(merged.desktop?.wslWorkspaces).toEqual([
      { hostId: host.hostId, installationId: 'server-install', rows: [expect.any(Object)] }
    ])
  })

  it('nests a scoped cross-store child under its desktop parent', () => {
    const parent = row(scope('parent'), { worktreeInstanceId: 'parent-instance' })
    const child = row(scope('child'), {
      hostId: 'runtime:server',
      worktreeInstanceId: 'child-instance',
      crossStoreParent: {
        childWorkspaceKey: worktreeWorkspaceKey(scope('child')),
        childInstanceId: 'child-instance',
        parent: {
          installationId: 'own-install',
          workspaceKey: worktreeWorkspaceKey('parent'),
          instanceId: 'parent-instance'
        },
        origin: 'orchestration',
        capture: { source: 'orchestration-context', confidence: 'inferred' },
        createdAt: 1
      }
    })

    const children = getMobileWorkspaceLineageChildren(
      [parent, child],
      undefined,
      [],
      undefined,
      (listed) => ({
        key: listed.worktreeId.slice(listed.worktreeId.lastIndexOf('\u0000') + 1),
        stores: {
          ownInstallationId: 'own-install',
          servers: [{ hostId: 'runtime:server', installationId: 'server-install' }]
        }
      })
    )

    expect(children.get(getWorktreeRowIdentity(parent))).toEqual([child])
  })
})
