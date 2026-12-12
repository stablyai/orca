import { describe, expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createBotOwnerMatcher, type BotHomeOwner } from '../../../../../../shared/bots/bot-homes'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import {
  folderWorkspaceKey,
  type WorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceLineage } from '../../../../../../shared/worktree/lineage-types'
import type { AppState } from '@/store/types'
import { hasWorktreeParentLink } from './worktree-context-menu-policy'
import { getWorktreeRemoveParentAction } from './WorktreeRemoveParentMenuItem'

const INST_ID = 'inst-alpha'
const AGENT_ID = 'agent-pippin'
const AGENT_HOME_ID = 'fw-pippin-home'

const agentHome: FolderWorkspace = {
  id: AGENT_HOME_ID,
  projectGroupId: 'pg-1',
  name: 'Pippin',
  folderPath: '/tmp/pippin-home',
  connectionId: null,
  executionHostId: 'local',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 100,
  createdAt: 100,
  updatedAt: 100
}

const agentRecord: BotHomeOwner = {
  folderWorkspaceId: AGENT_HOME_ID,
  hostId: 'local'
}

const matchAgentOwner = createBotOwnerMatcher([
  { botId: AGENT_ID, hostId: 'local', installationId: INST_ID }
])

describe('worktree-context-menu-policy Move to Project / Remove from Parent', () => {
  it('shows Move to Project for a botOwner-only workspace with no lineage link', () => {
    const worktree = makeWorktree({
      id: 'acme-widgets::/work/aspen-orphan',
      repoId: 'acme-widgets',
      hostId: 'local',
      botOwner: { installationId: INST_ID, botId: AGENT_ID, how: 'created' }
    })

    expect(hasWorktreeParentLink(worktree, {}, {}, {}, matchAgentOwner)).toBe(true)
    expect(
      getWorktreeRemoveParentAction({
        worktree,
        folderAncestors: [],
        bots: [agentRecord],
        matchBotOwner: matchAgentOwner
      })
    ).toEqual({ kind: 'move-to-project', label: 'Move to Project' })
  })

  it('hides the entry for plain, released, or unlisted-agent workspaces with no lineage link', () => {
    const plain = makeWorktree({
      id: 'acme-widgets::/work/plain',
      repoId: 'acme-widgets',
      hostId: 'local'
    })
    const released = makeWorktree({
      id: 'acme-widgets::/work/released',
      repoId: 'acme-widgets',
      hostId: 'local',
      botOwner: { installationId: INST_ID, botId: AGENT_ID, how: 'created', released: true }
    })
    const deletedAgent = makeWorktree({
      id: 'acme-widgets::/work/deleted-agent',
      repoId: 'acme-widgets',
      hostId: 'local',
      botOwner: { installationId: INST_ID, botId: 'agent-gone', how: 'created' }
    })

    expect(hasWorktreeParentLink(plain, {}, {}, {}, matchAgentOwner)).toBe(false)
    expect(hasWorktreeParentLink(released, {}, {}, {}, matchAgentOwner)).toBe(false)
    expect(hasWorktreeParentLink(deletedAgent, {}, {}, {}, matchAgentOwner)).toBe(false)
  })

  it('preserves lineage-based visibility and labels for agent-home and regular parents', () => {
    const agentHomeChild = makeWorktree({
      id: 'acme-widgets::/work/cedar-home-child',
      repoId: 'acme-widgets',
      hostId: 'local'
    })
    const childWorkspaceKey: WorkspaceKey = 'worktree:acme-widgets::/work/cedar-home-child'
    const entry: WorkspaceLineage = {
      childWorkspaceKey,
      parentWorkspaceKey: folderWorkspaceKey(AGENT_HOME_ID),
      origin: 'orchestration',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 100
    }
    const workspaceLineageByChildKey: AppState['workspaceLineageByChildKey'] = {
      'worktree:acme-widgets::/work/cedar-home-child': entry
    }

    expect(
      hasWorktreeParentLink(agentHomeChild, {}, workspaceLineageByChildKey, {}, matchAgentOwner)
    ).toBe(true)
    expect(
      getWorktreeRemoveParentAction({
        worktree: agentHomeChild,
        folderAncestors: [agentHome],
        bots: [agentRecord],
        matchBotOwner: matchAgentOwner
      })
    ).toEqual({ kind: 'move-to-project', label: 'Move to Project' })

    const regularChild = makeWorktree({
      id: 'acme-widgets::/work/birch-child',
      repoId: 'acme-widgets',
      hostId: 'local',
      instanceId: 'inst-child'
    })
    const worktreeLineageById = {
      [regularChild.id]: {
        worktreeId: regularChild.id,
        worktreeInstanceId: 'inst-child',
        parentWorktreeId: 'acme-widgets::/work/birch-parent',
        parentWorktreeInstanceId: 'inst-parent',
        origin: 'manual' as const,
        capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
        createdAt: 100
      }
    }

    expect(hasWorktreeParentLink(regularChild, worktreeLineageById, {}, {}, matchAgentOwner)).toBe(
      true
    )
    expect(
      getWorktreeRemoveParentAction({
        worktree: regularChild,
        folderAncestors: [],
        bots: [agentRecord],
        matchBotOwner: matchAgentOwner
      })
    ).toEqual({ kind: 'remove-from-parent', label: 'Remove from Parent' })
  })

  it('labels a botOwner-stamped workspace nested under a worker worktree as Move to Project', () => {
    const nestedWorker = makeWorktree({
      id: 'acme-widgets::/work/larch-nested',
      repoId: 'acme-widgets',
      hostId: 'local',
      instanceId: 'inst-larch',
      botOwner: { installationId: INST_ID, botId: AGENT_ID, how: 'created' }
    })
    const worktreeLineageById = {
      [nestedWorker.id]: {
        worktreeId: nestedWorker.id,
        worktreeInstanceId: 'inst-larch',
        parentWorktreeId: 'acme-widgets::/work/aspen-orphan',
        parentWorktreeInstanceId: 'inst-aspen',
        origin: 'manual' as const,
        capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
        createdAt: 100
      }
    }

    expect(hasWorktreeParentLink(nestedWorker, worktreeLineageById, {}, {}, matchAgentOwner)).toBe(
      true
    )
    expect(
      getWorktreeRemoveParentAction({
        worktree: nestedWorker,
        folderAncestors: [],
        bots: [agentRecord],
        matchBotOwner: matchAgentOwner
      })
    ).toEqual({ kind: 'move-to-project', label: 'Move to Project' })
  })
})
