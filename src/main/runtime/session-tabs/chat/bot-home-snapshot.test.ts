import { expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { placeBotHomeInSnapshot } from './bot-home-snapshot'

const HOME = 'home-session'

it('keeps Home first in the split a client dragged it to instead of the top-left group', () => {
  const chat = (id: string, sessionId: string) => ({
    type: 'agent-session' as const,
    id,
    title: id,
    sessionId,
    agent: 'claude' as const,
    isActive: id === 'home'
  })
  const snapshot: RuntimeMobileSessionTabsSnapshot = {
    worktree: 'bot-ws',
    publicationEpoch: 'e',
    snapshotVersion: 1,
    activeGroupId: 'right',
    activeTabId: 'home',
    activeTabType: 'agent-session',
    tabGroups: [
      { id: 'left', activeTabId: 'side', tabOrder: ['side'] },
      { id: 'right', activeTabId: 'home', tabOrder: ['other', 'home'] }
    ],
    tabGroupLayout: {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: { type: 'leaf', groupId: 'right' }
    },
    tabs: [chat('side', 'side-session'), chat('other', 'other-session'), chat('home', HOME)]
  }

  expect(placeBotHomeInSnapshot(snapshot, HOME, 'home').tabGroups).toEqual([
    { id: 'left', activeTabId: 'side', tabOrder: ['side'] },
    { id: 'right', activeTabId: 'home', tabOrder: ['home', 'other'] }
  ])
})
