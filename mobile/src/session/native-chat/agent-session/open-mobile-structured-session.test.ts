import { describe, expect, it, vi } from 'vitest'
import type { StructuredSessionOpenSource } from '../../../../../src/shared/agent-session/view/open-structured-agent-session'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { openMobileStructuredSession } from './open-mobile-structured-session'

const NFD_DIR = 'ア\u30d5\u309aリ'
const NFC_DIR = 'ア\u30d7リ'
const NFC_WORKTREE = `repo-1::/v/${NFC_DIR}/task`
const NFD_WORKTREE = `repo-1::/v/${NFD_DIR}/task`
const SESSION_ID = 'sess-claude-1'
const TAB_ID = `structured-agent-session-${SESSION_ID}`

describe('openMobileStructuredSession', () => {
  it('reuses loaded inventory across NFD/NFC worktree spellings without falling through to reveal', async () => {
    const calls: string[] = []
    const sendRequest = vi.fn(async (method: string) => {
      calls.push(method)
      if (method === 'orchestration.partyLocation') {
        return {
          ok: true as const,
          result: {
            location: { kind: 'chat', sessionId: SESSION_ID, worktreeId: NFD_WORKTREE }
          }
        }
      }
      if (method === 'session.tabs.activate') {
        return { ok: true as const, result: { worktree: NFC_WORKTREE, tabs: [] } }
      }
      throw new Error(`unexpected RPC method: ${method}`)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openMobileStructuredSession only calls getState, getGeneration, sendRequest, and onStateChange.
    const client = {
      getState: () => 'connected' as const,
      getGeneration: () => 1,
      sendRequest,
      onStateChange: () => () => {}
    } as unknown as RpcClient

    const result = await openMobileStructuredSession({
      client,
      source: { kind: 'notification', sessionId: SESSION_ID, worktreeId: NFC_WORKTREE },
      current: () => true,
      inventory: {
        worktreeId: NFC_WORKTREE,
        tabs: [{ id: TAB_ID, sessionId: SESSION_ID, agent: 'claude' }]
      }
    })

    expect(result).toEqual({
      kind: 'opened',
      target: { sessionId: SESSION_ID, worktreeId: NFD_WORKTREE, agent: 'claude' },
      tab: { id: TAB_ID, sessionId: SESSION_ID, agent: 'claude' }
    })
    expect(calls).toEqual(['orchestration.partyLocation', 'session.tabs.activate'])
  })

  describe("a group member's chat", () => {
    const MEMBER = 'bot-group-member-1'
    const named: StructuredSessionOpenSource = {
      kind: 'notification',
      sessionId: MEMBER,
      worktreeId: 'folder:bot-home'
    }
    const history: StructuredSessionOpenSource = {
      kind: 'history',
      structuredSession: { sessionId: MEMBER, workspaceId: 'folder:bot-home' }
    }
    const foundByLookup: StructuredSessionOpenSource = {
      kind: 'sender',
      party: { address: 'bot:Writer', orcaSessionId: null, terminalHandle: null },
      messageIds: []
    }
    const group = (room: object) => ({
      id: 'g-1',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: 'room',
      folderWorkspaceId: 'folder-1',
      createdAt: 1,
      members: [],
      replyMode: { kind: 'all' },
      ...room
    })
    const holder = [{ botId: 'b-1', sessionId: MEMBER }]
    const inThread = group({ threads: [{ id: 't-1', createdAt: 1, members: holder }] })
    const listed = (...groups: object[]) => ({ ok: true, result: { groups } })
    const refused = (code: string) => ({ ok: false, error: { code, message: code } })

    // Any request besides the lookup and the groups read (a tab activation, a reveal) throws.
    async function open(source: StructuredSessionOpenSource, groupsReply: object) {
      const sendRequest = async (method: string) => {
        if (method === 'orchestration.partyOpen') {
          const location = { kind: 'chat', sessionId: MEMBER, worktreeId: 'folder:bot-home' }
          return { ok: true, result: { location } }
        }
        if (method === 'bots.groups.list') {
          return groupsReply
        }
        throw new Error(`unexpected RPC method: ${method}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openMobileStructuredSession only calls getState, getGeneration, sendRequest, and onStateChange.
      const client = {
        getState: () => 'connected' as const,
        getGeneration: () => 1,
        sendRequest,
        onStateChange: () => () => {}
      } as unknown as RpcClient
      return openMobileStructuredSession({ client, source, current: () => true })
    }

    it.each([
      ['named by a notification', named, inThread, 't-1'],
      ['named by a history row', history, group({ members: holder }), undefined],
      ['found by a sender lookup', foundByLookup, inThread, 't-1'],
      ['that has left its room', named, group({ formerSessionIds: [MEMBER] }), undefined]
    ])('opens as its room when %s', async (_name, source, room, threadId) => {
      await expect(open(source, listed(room))).resolves.toEqual({
        kind: 'room',
        groupId: 'g-1',
        threadId
      })
    })

    it.each([
      ['no room holds it', listed(group({})), 'gone'],
      ['the groups read fails', refused('internal'), 'unreachable'],
      ['the host is too old to list groups', refused('method_not_found'), 'unsupported']
    ])('is refused, never revealed, when %s', async (_name, reply, reason) => {
      for (const source of [named, foundByLookup]) {
        // Marked as the room's, so a bot link says why in the room's terms.
        await expect(open(source, reply)).resolves.toMatchObject({
          kind: 'failed',
          failure: { reason },
          room: true
        })
      }
    })
  })
})
