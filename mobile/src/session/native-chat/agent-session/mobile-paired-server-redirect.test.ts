import { expect, it, vi } from 'vitest'
import { rememberRegisteredAgentMarks } from '../../../agents/registered-agent-marks'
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

it('scopes worker open failure messages to the active host instead of leaking another host mark', async () => {
  const caps = {
    rewind: false,
    compact: false,
    threadGoal: false,
    contextUsage: false,
    imagePrompts: false,
    steering: 'queue' as const,
    approvalEnforcement: 'orca' as const
  }
  rememberRegisteredAgentMarks(
    [{ agent: 'my-acp-worker', displayName: 'Work', custom: true, capabilities: caps }],
    'worker-host-a'
  )
  rememberRegisteredAgentMarks(
    [{ agent: 'my-acp-worker', displayName: 'Personal', custom: true, capabilities: caps }],
    'worker-host-b'
  )
  const clientA = createFakeRpcClient()
  clientA.getHostScope = () => 'worker-host-a\nlocal'
  clientA.sendRequest = async () => ({
    id: 'gone',
    ok: true,
    result: { location: { kind: 'gone' } }
  })
  const toast = await new Promise<string>((resolve) => {
    openBotItemWorker(
      { key: 'w1', title: 'my-acp-worker', state: 'running', startedAt: 0, dispatchId: 'd1' },
      {
        client: clientA,
        hostId: 'worker-host-a',
        current: () => true,
        loaded: [],
        open: () => resolve('opened'),
        room: () => resolve('room'),
        showToast: resolve
      }
    )
  })
  expect(toast).toContain('Work')
  expect(toast).not.toContain('Personal')
})

it('fails closed to unresolved scope when a remote worker owner cannot be found', async () => {
  const caps = {
    rewind: false,
    compact: false,
    threadGoal: false,
    contextUsage: false,
    imagePrompts: false,
    steering: 'queue' as const,
    approvalEnforcement: 'orca' as const
  }
  rememberRegisteredAgentMarks(
    [{ agent: 'my-acp-remote-miss', displayName: 'Work', custom: true, capabilities: caps }],
    'worker-origin-a'
  )
  const clientA = createFakeRpcClient()
  clientA.getHostScope = () => 'worker-origin-a\nlocal'
  clientA.sendRequest = async () => ({
    id: 'remote-miss',
    ok: true,
    result: {
      location: {
        kind: 'terminal',
        handle: 'worker',
        environmentId: 'remote-srv',
        peerFingerprint: 'missing-peer'
      }
    }
  })
  const toast = await new Promise<string>((resolve) => {
    openBotItemWorker(
      {
        key: 'w2',
        title: 'my-acp-remote-miss',
        state: 'running',
        startedAt: 0,
        dispatchId: 'd2'
      },
      {
        client: clientA,
        hostId: 'worker-origin-a',
        getAllClients: () => [],
        current: () => true,
        loaded: [],
        open: () => resolve('opened'),
        room: () => resolve('room'),
        showToast: resolve
      }
    )
  })
  expect(toast).toContain('My ACP Remote Miss')
  expect(toast).not.toContain('Work')
})
