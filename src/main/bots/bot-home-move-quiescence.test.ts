import { expect, it, vi } from 'vitest'
import { botHomeMoveQuiescence } from './bot-home-move-quiescence'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../shared/bot-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const { records } = vi.hoisted(() => ({ records: new Array<unknown>() }))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: {
      store: {
        waitForPendingMutations: async () => {},
        listHeldSessionIds: () => [],
        isSessionUnreadable: () => false,
        listRecords: () => records
      }
    }
  })
}))

it('refuses a completed-turn chat whose runtime still owns its lease and identifies it', async () => {
  const release = vi.fn()
  records.splice(0, records.length, {
    sessionId: 'pinned-home-id',
    conversationName: 'Home',
    location: { workspaceId: folderWorkspaceKey('workspace') },
    lease: { claimStatus: 'claimed', ownerProcess: 'still-alive' }
  })
  const guard = botHomeMoveQuiescence({
    acquire: async () => release,
    ensureHost: async () => {},
    ptys: () => new Map(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The refusal exits before reading the runtime store.
    store: () => ({}) as RuntimeStore
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This refusal reads only folderWorkspaceId and optional shares.
  await expect(guard({ folderWorkspaceId: 'workspace' } as Bot)).rejects.toThrow(
    'Home (pinned-home-id)'
  )
  expect(release).toHaveBeenCalledOnce()
  records.splice(0)
})
