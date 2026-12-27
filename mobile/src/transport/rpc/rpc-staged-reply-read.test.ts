import { describe, expect, it } from 'vitest'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../src/shared/remote-runtime/remote-runtime-memory-limits'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RuntimeRpcReadStagedReplyParamsSchema,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS
} from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { createStableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../connection/mobile-runtime-client-capabilities'
import { readWorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import type { RpcClient } from './rpc-client-contract'
import { MOBILE_STAGED_REPLY_MAX_CHARS, readMobileStagedReply } from './rpc-staged-reply-read'
import type { RpcResponse } from './rpc-wire-types'

const meta = { runtimeId: 'desktop' }

// The desktop's reply rule: over 4 MB, a client that reads parts gets a handle, any other gets reply_too_large.
function desktopSession(result: unknown): { session: RpcClient; partReads: () => number } {
  const staged = new Map<string, string>()
  let partReads = 0
  let nextId = 0
  const sendRequest = async (method: string, params?: unknown): Promise<RpcResponse> => {
    const id = `r${++nextId}`
    if (method === RUNTIME_RPC_READ_STAGED_REPLY_METHOD) {
      partReads += 1
      const { replyId, offset } = RuntimeRpcReadStagedReplyParamsSchema.parse(params)
      const text = staged.get(replyId) ?? ''
      const end = Math.min(offset + RUNTIME_RPC_STAGED_REPLY_PART_CHARS, text.length)
      if (end === text.length) {
        staged.delete(replyId)
      }
      return { id, ok: true, result: { text: text.slice(offset, end) }, _meta: meta }
    }
    const reply = JSON.stringify({ id, ok: true, result, _meta: meta })
    if (Buffer.byteLength(reply, 'utf8') <= REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES) {
      const oneFrame: RpcResponse = JSON.parse(reply)
      return oneFrame
    }
    if (!MOBILE_RUNTIME_CLIENT_CAPABILITIES.includes(RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)) {
      return {
        id,
        ok: false,
        error: { code: 'reply_too_large', message: 'too large' },
        _meta: meta
      }
    }
    staged.set('staged-1', reply)
    return {
      id,
      ok: false,
      error: {
        code: 'reply_staged',
        message: 'staged',
        data: { replyId: 'staged-1', length: reply.length }
      },
      _meta: meta
    }
  }
  const session: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { session, partReads: () => partReads }
}

describe('staged replies', () => {
  it('reads a desktop catalog larger than one reply, whole, through the logical client', async () => {
    // Thousands of workspaces with agents: well over 4 MB and the CLI reader's 256K-token budget.
    const worktrees = Array.from({ length: 4000 }, (_, index) => ({
      worktreeId: `repo::/work/w${index}`,
      displayName: `w${index}`,
      repo: 'repo',
      branch: `b${index}`,
      agents: [0, 1, 2, 3, 4, 5].map((pane) => ({
        paneKey: `tab-${index}:${pane}`,
        state: 'working',
        agentType: 'claude',
        updatedAt: index,
        activity: { listed: true, unread: false },
        prompt: 'p'.repeat(150)
      }))
    }))
    const desktop = desktopSession({ worktrees, snapshotId: 'snap-1' })
    const client = createStableLogicalRpcClient(desktop.session, 'relay')

    const catalog = await readWorktreeCatalogSnapshot(client, undefined)

    expect(catalog.worktrees).toHaveLength(4000)
    expect(catalog.worktrees[3999]).toEqual(worktrees[3999])
    expect(catalog.snapshotId).toBe('snap-1')
    expect(desktop.partReads()).toBeGreaterThan(1)
  })

  it('refuses a staged reply over the phone cap without reading its parts', async () => {
    let sent = 0
    const session = {
      sendRequest: async (): Promise<RpcResponse> => {
        sent += 1
        return { id: 'part', ok: true, result: { text: '{}' } }
      }
    }
    const staged: RpcResponse = {
      id: 'r1',
      ok: false,
      error: {
        code: 'reply_staged',
        message: 'staged',
        data: { replyId: 'big', length: MOBILE_STAGED_REPLY_MAX_CHARS + 1 }
      }
    }

    const read = await readMobileStagedReply(staged, session, undefined)

    expect(read).toMatchObject({ id: 'r1', ok: false, error: { code: 'reply_too_large' } })
    expect(sent).toBe(0)
  })
})
