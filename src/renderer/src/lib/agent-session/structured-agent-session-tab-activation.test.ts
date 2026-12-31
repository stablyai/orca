import { describe, expect, it } from 'vitest'
import { findStructuredAgentSessionTab } from './structured-agent-session-tab-activation'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'

const tab = (executionHostId: string): Tab =>
  ({
    id: `${executionHostId}-tab`,
    worktreeId: 'repo::/same/path',
    contentType: 'agent-session',
    entityId: 'provider-session',
    executionHostId
  }) as Tab

describe('findStructuredAgentSessionTab host identity', () => {
  it('does not select a same-id chat tab from another execution host', () => {
    const tabs = {
      'repo::/same/path': [tab('runtime:other')]
    }

    const found = findStructuredAgentSessionTab(tabs, {
      workspaceId: 'repo::/same/path',
      sessionId: 'provider-session',
      executionHostId: 'runtime:requested'
    })

    expect(found).toBeNull()
  })
})
