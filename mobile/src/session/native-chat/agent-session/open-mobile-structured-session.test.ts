import { describe, expect, it, vi } from 'vitest'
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
})
