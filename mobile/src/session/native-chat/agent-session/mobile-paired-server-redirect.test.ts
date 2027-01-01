import { expect, it, vi } from 'vitest'
import { openBotItemWorker } from '../../../bots/items/bot-item-worker-open'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { MobileSessionRouteParams } from '../../mobile-session-route'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))

it('opens a worker terminal only on its recorded peer and drops a reply after the pairing changes', async () => {
  const home = createFakeRpcClient()
  home.sendRequest = async () => ({
    id: 'home',
    ok: true,
    result: {
      location: {
        kind: 'terminal',
        handle: 'worker',
        environmentId: 'alias',
        peerFingerprint: 'owner'
      }
    }
  })
  function open(replace: boolean) {
    let paired = createFakeRpcClient()
    paired.sendRequest = async (method) => {
      if (replace) {
        paired = createFakeRpcClient()
      }
      return {
        id: 'worker',
        ok: true,
        result:
          method === 'terminal.focus'
            ? { focus: { worktreeId: 'folder:/worker' } }
            : { tabs: [{ type: 'terminal', id: 'tab', terminal: 'worker', leafId: 'leaf' }] }
      }
    }
    return new Promise<MobileSessionRouteParams | null>((resolve) => {
      openBotItemWorker(
        { key: 'work', title: 'Work', state: 'running', startedAt: 0, dispatchId: 'work' },
        {
          client: home,
          hostId: 'home',
          getAllClients: () => [
            { hostId: 'alias', client: home, pairedPeerFingerprint: 'other' },
            { hostId: 'desktop', client: paired, pairedPeerFingerprint: 'owner' }
          ],
          current: () => true,
          loaded: [],
          open: resolve,
          room: () => resolve(null),
          showToast: () => resolve(null)
        }
      )
    })
  }
  expect(await open(false)).toEqual({
    hostId: 'desktop',
    worktreeId: 'folder:/worker',
    paneKey: 'tab:leaf'
  })
  expect(await open(true)).toBeNull()
})
