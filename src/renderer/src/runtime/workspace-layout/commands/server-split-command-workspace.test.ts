import { afterEach, expect, it, vi } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { provideServerLayoutApplyRoutes } from '../server/server-layout-apply-routes'
import { sendLayoutApply } from './layout-apply-send'

const call = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ ok: true, result: {} })))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<typeof RuntimeRpcCall>()),
  callRuntimeRpc: call
}))

const ENV = 'wsl:Ubuntu'
const HOST = 'runtime:wsl%3AUbuntu'
const WS = 'repo-1::/home/me/app'

afterEach(() => setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }))

it("names a server's split workspace with its host to this window's main, and bare to the server", () => {
  const stop = provideServerLayoutApplyRoutes(ENV, () => ({
    environmentId: ENV,
    serverTabId: (id) => id,
    desktopTabId: (id) => id,
    redraw: () => {}
  }))
  setWindowOwnershipSnapshot({
    claims: [
      {
        windowKey: 'second',
        claims: [{ kind: 'group', hostId: HOST, workspaceKey: WS, groupId: 'g' }]
      }
    ],
    ownerByWorkspace: {}
  })
  const state: Parameters<typeof sendLayoutApply>[0] = {
    repos: [],
    worktreesByRepo: {
      'repo-1': [{ id: WS, repoId: 'repo-1', hostId: HOST, runtimeOwnerEnvironmentId: ENV }]
    },
    detectedWorktreesByRepo: {},
    runtimeEnvironments: [{ id: ENV }]
  }
  const handlers = { apply: () => {}, asToday: () => {} }
  sendLayoutApply(
    state,
    WS,
    { type: 'splitGroup', tabId: 't', besideGroupId: 'g', direction: 'right' },
    handlers
  )
  sendLayoutApply(state, WS, { type: 'setTabProps', tabId: 't', color: 'red' }, handlers)
  stop()

  expect(call.mock.calls).toMatchObject([
    [{ kind: 'local' }, 'layout.apply', { command: { workspace: `${HOST}|${WS}` } }],
    [
      { kind: 'environment', environmentId: ENV },
      'layout.apply',
      { command: { workspace: WS } },
      {}
    ]
  ])
})
