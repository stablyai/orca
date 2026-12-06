import { expect, it, vi } from 'vitest'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_CALL_IN_PARTS_METHOD,
  RuntimeRpcReadStagedReplyParamsSchema
} from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { WORKTREE_PS_PAGES_RUNTIME_CAPABILITY } from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import { createBridgeReplyInParts } from '../../mobile-web-shell/bridge/client-state/bridge-client-reply-in-parts'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { RpcClientRequestTracker } from '../../transport/rpc/rpc-client-request-tracker'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../workspace-list/workspace-list-types'
import type { WorktreeCatalogSnapshot } from './worktree-catalog-snapshot-client'
import { pageConnectionStamp } from './worktree-page-capability'
import { readHostedWorktreeCatalogSnapshot } from './worktree-catalog-page-read'

const row: Worktree = {
  worktreeId: 'seed::/seeded',
  repoId: 'seed',
  repo: 'Seeded',
  branch: 'main',
  displayName: 'Seeded',
  path: '/seeded',
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null
}
const invalidDelta = { snapshotId: 'delta', baseSnapshotId: 'base', rowsFromBase: [99] }
const full = { snapshotId: 'full', worktrees: [row] }

function ok(result: unknown): RpcResponse {
  return { id: 'answer', ok: true, result, _meta: { runtimeId: 'test-runtime' } }
}

function staged(length: number): RpcResponse {
  return {
    id: 'answer',
    ok: false,
    error: { code: 'reply_in_parts', message: 'parts', data: { replyId: 'catalog', length } }
  }
}

function legacyFixture(answer: RpcClient['sendRequest']) {
  const calls: string[] = []
  const bridge = createBridgeReplyInParts(
    async (method, params, options) => {
      calls.push(method)
      options?.beforeSend?.()
      return method === 'status.get' ? ok({ capabilities: [] }) : answer(method, params, options)
    },
    () => true
  )
  const client: RpcClient = { ...createFakeRpcClient(), sendRequest: bridge.sendRequest }
  const connection = pageConnectionStamp(client)
  const held: WorktreeCatalogSnapshot = {
    snapshotId: 'base',
    worktrees: [row],
    legacy: { connection, authority: connection, scope: 'host-list' }
  }
  return { client, held, calls }
}

it.each([false, true])(
  'uses exactly one forced full request after a legacy invalid delta (full succeeds: %s)',
  async (recovers) => {
    const tokens: (string | null)[] = []
    const { client, held, calls } = legacyFixture(async (method, wrapped) => {
      expect(method).toBe(RUNTIME_RPC_CALL_IN_PARTS_METHOD)
      if (!(wrapped && typeof wrapped === 'object' && 'params' in wrapped)) {
        throw new Error('missing wrapped catalog parameters')
      }
      const params = wrapped.params
      if (!(params && typeof params === 'object' && 'afterSnapshotId' in params)) {
        throw new Error('missing catalog snapshot token')
      }
      const token = params.afterSnapshotId
      if (token !== null && typeof token !== 'string') {
        throw new Error('bad catalog snapshot token')
      }
      tokens.push(token)
      return ok(token === 'base' || !recovers ? invalidDelta : full)
    })
    const pending = readHostedWorktreeCatalogSnapshot(client, held)
    if (recovers) {
      await expect(pending).resolves.toMatchObject({ snapshotId: 'full', worktrees: [row] })
    } else {
      await expect(pending).rejects.toMatchObject({ code: 'invalid_response' })
    }
    expect(tokens).toEqual(['base', null])
    expect(calls).toEqual(['status.get', 'rpc.callInParts', 'rpc.callInParts'])
  }
)

it.each([false, true])(
  'observes a lost staged answer without another scan (cutover: %s)',
  async (cutover) => {
    const { client, held, calls } = legacyFixture(async (method) => {
      if (method === RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
        return staged(4096)
      }
      if (cutover) {
        throw new LogicalClientCutoverError(new Error('fixture cutover'))
      }
      return { id: 'answer', ok: false, error: { code: 'not_found', message: 'expired' } }
    })
    await expect(readHostedWorktreeCatalogSnapshot(client, held)).rejects.toThrow()
    expect(calls).toEqual(['status.get', 'rpc.callInParts', 'rpc.readStagedReply'])
  }
)

it('caps tiny positive staged parts through the same hosted hop allowance', async () => {
  const { client, held, calls } = legacyFixture(async (method) =>
    method === RUNTIME_RPC_CALL_IN_PARTS_METHOD ? staged(2048) : ok({ text: 'x' })
  )
  await expect(readHostedWorktreeCatalogSnapshot(client, held)).rejects.toMatchObject({
    code: 'page_limit_capacity'
  })
  expect(calls.filter((name) => name === RUNTIME_RPC_CALL_IN_PARTS_METHOD)).toHaveLength(1)
  expect(calls.filter((name) => name === RUNTIME_RPC_READ_STAGED_REPLY_METHOD)).toHaveLength(1024)
})

it('carries UTF-8 charges from a discarded staged delta into the next assembly', async () => {
  const padding = '京'.repeat(11 * 1024 * 1024)
  let asks = 0
  let text = ''
  const { client, held } = legacyFixture(async (method, params) => {
    if (method === RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
      text = JSON.stringify(ok({ ...(asks++ === 0 ? invalidDelta : full), padding }))
      return staged(text.length)
    }
    const { offset } = RuntimeRpcReadStagedReplyParamsSchema.parse(params)
    return ok({ text: text.slice(offset, offset + 1024 * 1024) })
  })
  await expect(readHostedWorktreeCatalogSnapshot(client, held)).rejects.toMatchObject({
    code: 'page_limit_capacity'
  })
  expect(asks).toBe(2)
})

it('classifies a requester deadline before the overall deadline without replaying a start', async () => {
  vi.useFakeTimers()
  let started = 0
  const requester = new RpcClientRequestTracker({
    nextId: () => 'uncorrelated-start',
    getState: () => 'connected',
    waitForConnected: async () => {},
    sendFrame: () => {
      started += 1
      return true
    }
  })
  const client: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: async (method, params, options) => {
      if (method === 'status.get') {
        return ok({ capabilities: [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] })
      }
      return requester.sendRequest(method, params, options)
    }
  }
  try {
    const failure = expect(
      readHostedWorktreeCatalogSnapshot(client, undefined)
    ).rejects.toMatchObject({
      code: 'page_limit_time',
      retryable: true
    })
    await vi.advanceTimersByTimeAsync(15_001)
    await failure
    expect(started).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})
