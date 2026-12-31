import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LocalChatTabs } from '../../session-tabs/chat/local-chat-tabs'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { ListedDocumentClose } from './listed-document-close'
import type { DocumentAsk } from './tab-close-refusals'

const WORKTREE_ID = 'folder:bot-home'
const SESSION_ID = 'session-settled'
const TAB_ID = `agent-session:${SESSION_ID}`

function createHeadlessChatCloseHarness() {
  const snapshots = new MobileSessionSnapshotsByWorktree()
  const tab = {
    type: 'agent-session' as const,
    id: TAB_ID,
    sessionId: SESSION_ID,
    agent: 'claude' as const,
    title: 'Finished chat',
    isActive: true
  }
  const snapshot = {
    worktree: WORKTREE_ID,
    publicationEpoch: 'headless-hydrated:1',
    snapshotVersion: 1,
    activeGroupId: 'group-1',
    activeTabId: TAB_ID,
    activeTabType: 'agent-session' as const,
    tabGroups: [{ id: 'group-1', activeTabId: TAB_ID, tabOrder: [TAB_ID] }],
    tabs: [tab]
  }
  snapshots.set(WORKTREE_ID, snapshot)
  const localChatTabs = new LocalChatTabs({
    snapshots,
    tryGetHostId: () => LOCAL_EXECUTION_HOST_ID,
    publish: (worktreeId, next) => {
      snapshots.set(worktreeId, next)
    }
  })
  const deps = {
    window: { windowNotifierFor: () => null },
    host: {
      service: {
        parts: {
          chats: {
            retireStructuredAgentSessionTabFromSnapshot: (
              id: string,
              expectedTabId?: string,
              worktreeId?: string
            ) => localChatTabs.retire(id, expectedTabId, worktreeId)
          }
        }
      }
    },
    sessions: { workspaceSessions: { tryGetHostId: () => LOCAL_EXECUTION_HOST_ID } },
    tabs: { mobileSessionTabsByWorktree: snapshots }
  }
  const close = new ListedDocumentClose(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeChat only touches the subset of deps constructed above.
    deps as unknown as ConstructorParameters<typeof ListedDocumentClose>[0]
  )
  const ask = {
    worktreeId: WORKTREE_ID,
    tabId: TAB_ID,
    options: { person: 'owner', reason: 'user' },
    observedPtyIds: null,
    snapshot,
    tab,
    authorized: null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DocumentAsk fields required by closeChat are all populated above.
  return { close, ask: ask as unknown as DocumentAsk, snapshots }
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

describe('ListedDocumentClose chat close without a session host', () => {
  it('refuses as retirement-owner and keeps the snapshot row when there is no window', async () => {
    setStructuredAgentSessionHost(null)
    const { close, ask, snapshots } = createHeadlessChatCloseHarness()

    const { closed, declined } = close.start(ask)
    expect(await closed).toBe(false)
    expect(declined).toEqual({
      closed: true,
      refused: true,
      refusalReason: 'retirement-owner'
    })
    expect(snapshots.get(WORKTREE_ID)?.tabs.map((row) => row.id)).toEqual([TAB_ID])
  })
})
