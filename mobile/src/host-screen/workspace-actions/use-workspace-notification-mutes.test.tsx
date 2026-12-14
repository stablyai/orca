import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { UiUpdate } from '../../../../src/shared/rpc-contract/client-ui/client-ui-params'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useWorkspaceNotificationMutes } from './use-workspace-notification-mutes'

it('preserves other workspace mutes when a paired host forbids the atomic RPC', async () => {
  let notificationsMutedByWorktree: Record<string, boolean> = { existing: true }
  const client: RpcClient = {
    ...createFakeRpcClient(),
    async sendRequest(method, params) {
      if (method === 'ui.setWorkspaceNotificationMuted') {
        return {
          id: 'atomic',
          ok: false,
          error: {
            code: 'forbidden',
            message: "Method 'ui.setWorkspaceNotificationMuted' is not available to mobile clients"
          }
        }
      }
      if (method === 'ui.set') {
        notificationsMutedByWorktree = UiUpdate.parse(params).notificationsMutedByWorktree ?? {}
      } else if (method !== 'ui.get') {
        throw new Error(`Unexpected method: ${method}`)
      }
      return { id: method, ok: true, result: { ui: { notificationsMutedByWorktree } } }
    }
  }

  let renderer: ReactTestRenderer | undefined
  let mutes: ReturnType<typeof useWorkspaceNotificationMutes> | undefined
  function Harness() {
    mutes = useWorkspaceNotificationMutes({ client, connState: 'connected', menuOpen: false })
    return null
  }

  try {
    await act(async () => {
      renderer = create(<Harness />)
    })
    await act(async () => mutes!.setMuted('target', true))
    expect(notificationsMutedByWorktree).toEqual({ existing: true, target: true })

    await act(async () => mutes!.setMuted('target', false))
    expect(notificationsMutedByWorktree).toEqual({ existing: true })
  } finally {
    await act(async () => renderer?.unmount())
  }
})
