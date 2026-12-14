import { describe, expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createBotOwnerMatcher } from '../../../../../../shared/bots/bot-homes'
import type { AppState } from '@/store/types'
import { hasWorktreeParentLink } from './worktree-context-menu-policy'

const INST_ID = 'inst-alpha'
const AGENT_ID = 'agent-pippin'

const matchAgentOwner = createBotOwnerMatcher([
  { botId: AGENT_ID, hostId: 'local', installationId: INST_ID }
])

describe('hasWorktreeParentLink', () => {
  it('treats an active agent owner stamp as unlinkable, ignores plain/released/unlisted rows, and keeps lineage links', () => {
    const ownerOnly = makeWorktree({
      id: 'acme-widgets::/work/aspen-orphan',
      repoId: 'acme-widgets',
      hostId: 'local',
      botOwner: { installationId: INST_ID, botId: AGENT_ID, how: 'created' }
    })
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
    const unlistedAgent = makeWorktree({
      id: 'acme-widgets::/work/deleted-agent',
      repoId: 'acme-widgets',
      hostId: 'local',
      botOwner: { installationId: INST_ID, botId: 'agent-gone', how: 'created' }
    })
    const topLevelAgent = makeWorktree({
      id: 'acme-widgets::/work/birch-top-level',
      repoId: 'acme-widgets',
      hostId: 'local',
      botOwner: {
        installationId: INST_ID,
        botId: AGENT_ID,
        how: 'created',
        placement: 'top-level'
      }
    })
    const lineageChild = makeWorktree({
      id: 'acme-widgets::/work/cedar-child',
      repoId: 'acme-widgets',
      hostId: 'local'
    })
    const workspaceLineageByChildKey: AppState['workspaceLineageByChildKey'] = {
      'worktree:acme-widgets::/work/cedar-child': {
        childWorkspaceKey: 'worktree:acme-widgets::/work/cedar-child',
        parentWorkspaceKey: 'folder:fw-pippin-home',
        origin: 'orchestration',
        capture: { source: 'manual-action', confidence: 'explicit' },
        createdAt: 100
      },
      'worktree:acme-widgets::/work/birch-top-level': {
        childWorkspaceKey: 'worktree:acme-widgets::/work/birch-top-level',
        origin: 'orchestration',
        capture: { source: 'orchestration-context', confidence: 'explicit' },
        taskId: 'task-1',
        orchestrationRunId: 'run-1',
        createdAt: 100
      }
    }

    expect(hasWorktreeParentLink(ownerOnly, {}, {}, {}, matchAgentOwner)).toBe(true)
    expect(hasWorktreeParentLink(plain, {}, {}, {}, matchAgentOwner)).toBe(false)
    expect(hasWorktreeParentLink(released, {}, {}, {}, matchAgentOwner)).toBe(false)
    expect(hasWorktreeParentLink(unlistedAgent, {}, {}, {}, matchAgentOwner)).toBe(false)
    expect(hasWorktreeParentLink(topLevelAgent, {}, {}, {}, matchAgentOwner)).toBe(false)
    expect(
      hasWorktreeParentLink(topLevelAgent, {}, workspaceLineageByChildKey, {}, matchAgentOwner)
    ).toBe(false)
    expect(
      hasWorktreeParentLink(lineageChild, {}, workspaceLineageByChildKey, {}, matchAgentOwner)
    ).toBe(true)
  })
})
