// A fake connection for reads of a host's bots: its sends run `beforeSend` first, as the real client does,
// and stay out until the test answers them.
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'

export type WireRequest = {
  method: string
  params: unknown
  resolve: (reply: RpcResponse) => void
}

export function wire(connectedAt = 1): {
  client: RpcClient
  /** Everything sent but status.get, in order. */
  sent: WireRequest[]
  status: WireRequest[]
  reconnect: () => void
} {
  const sent: WireRequest[] = []
  const status: WireRequest[] = []
  let at = connectedAt
  const fake = createFakeRpcClient({ getLastConnectedAt: () => at })
  const client: RpcClient = {
    ...fake,
    sendRequest: (method: string, params?: unknown, options?: SendRequestOptions) =>
      new Promise<RpcResponse>((resolve, reject) => {
        try {
          options?.beforeSend?.()
        } catch (error) {
          reject(error)
          return
        }
        ;(method === 'status.get' ? status : sent).push({ method, params, resolve })
      })
  }
  return { client, sent, status, reconnect: () => (at += 1) }
}

export const statusReply = (): RpcResponse => ({
  id: 'status',
  ok: true,
  result: { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] }
})

/** One bot's listing; `bot` and `extra` add its fields and the list's. */
export const listReply = (
  name: string,
  bot: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
): RpcResponse => ({
  id: 'list',
  ok: true,
  result: {
    botsEnabled: true,
    bots: [
      {
        id: 'bot-1',
        name,
        folder: 'one',
        folderWorkspaceId: 'fw-1',
        agent: 'claude',
        paused: false,
        avatar: null,
        notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
        members: [],
        slack: null,
        linear: null,
        github: null,
        google: false,
        ...bot
      }
    ],
    hideBotCreatedWorkspaces: false,
    botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
    waits: {},
    needsYou: {},
    ...extra
  }
})

export const flushed = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 0))
