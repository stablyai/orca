import { afterEach, expect, it } from 'vitest'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { emptyTerminalSessionProfile } from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import type { ChatTabChange } from './agent-session-tab-layout'
import { filterRestorableStartupChatTabChanges } from './startup-chat-tab-batch'

const KEY = 'folder:folder-1'
const OPEN: ChatTabChange = { open: { sessionId: 'session-1', agent: 'claude', tabId: 'chat-1' } }

/** A store whose folder row is gone, with the load-time repo answer `loadValidRepoIds`. */
function rowlessFolderStore(loadValidRepoIds: Set<string> | null) {
  return {
    getLoadValidRepoIds: () => loadValidRepoIds,
    getRepos: () => [],
    getRepo: () => undefined,
    getFolderWorkspace: () => undefined,
    getWorkspaceSession: () => JSON.parse(emptyTerminalSessionProfile()).workspaceSession
  }
}

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

it("restores a row-less moved folder's chat", async () => {
  const seeded = await seedRecordedWslMove({
    kind: 'folder',
    id: 'folder-1',
    displayName: 'notes',
    path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
    distro: 'Ubuntu'
  })
  cleanups.push(seeded.cleanup)

  const entries = filterRestorableStartupChatTabChanges(
    rowlessFolderStore(new Set()),
    new Map([[KEY, [OPEN]]])
  )

  expect(entries).toEqual([{ worktreeId: KEY, changes: [OPEN] }])
})

it('restores a row-less folder chat while load could not prove which projects moved', () => {
  const entries = filterRestorableStartupChatTabChanges(
    rowlessFolderStore(null),
    new Map([[KEY, [OPEN]]])
  )

  expect(entries).toEqual([{ worktreeId: KEY, changes: [OPEN] }])
})
