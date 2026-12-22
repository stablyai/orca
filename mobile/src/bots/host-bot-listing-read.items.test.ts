import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

// Only the listing's part is under test: the bot read's settings offer reaches the row's listing.
let mockTakesItems = false
const reply = { request: async () => ({}), interpret: () => null }
vi.mock('../host-screen/sidebar-feed/host-sidebar-feed-operations', () => ({
  readHostMethodReply: () => ({
    kind: 'answered',
    value: { workspaceLineage: {}, lineage: {}, unseen: {}, chats: [] }
  })
}))
vi.mock('./host-bots-operations', () => ({
  workspaceLineageRead: reply,
  botUpNextUnseenRead: reply,
  botHomeLinksRead: reply,
  botOwnChatsRead: reply
}))
vi.mock('./host-bots-read', () => ({
  readHostBots: async () => ({
    kind: 'bots',
    bots: [],
    hideBotCreated: false,
    enabled: true,
    takesCreate: true,
    takesTemplates: true,
    waits: {},
    needsYou: {},
    ...(mockTakesItems ? { takesItems: true } : {})
  })
}))
vi.mock('./bot-group-operations', () => ({
  groupList: { request: async () => ({}), interpret: () => ({ groups: [] }) }
}))
vi.mock('./bot-access-request-operations', () => ({ readHostAccessRequests: async () => null }))
vi.mock('./host-bot-listing', () => ({ newBotRefusal: () => undefined }))

const { NO_FACTS, readHostBotListing } = await import('./host-bot-listing-read')

async function listedTakesItems(takesItems: boolean) {
  mockTakesItems = takesItems
  const listing = await readHostBotListing(
    { hostId: LOCAL_EXECUTION_HOST_ID, hostLabel: 'Mac', client: {} as RpcClient, key: 'mac-1' },
    false,
    NO_FACTS,
    () => {}
  )
  return listing?.kind === 'listed' ? (listing.takesItems ?? false) : null
}

describe("a computer's bot listing", () => {
  it("carries its bot read's settings offer", async () => {
    expect(await listedTakesItems(true)).toBe(true)
  })

  it('offers none when the read offers none', async () => {
    expect(await listedTakesItems(false)).toBe(false)
  })
})
