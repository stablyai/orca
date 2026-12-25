import { expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  resolveLaunchedSelection,
  type PendingSessionSelection
} from '../tabs/pending-session-selection'
import { launchNewTabAgentThroughHost } from './new-tab-agent-host-launch'

vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

function startCommand() {
  const pendingSelectionRef: { current: PendingSessionSelection | null } = { current: null }
  const catalog = Promise.withResolvers<string[]>()
  const done = launchNewTabAgentThroughHost({
    client: {
      ...createFakeRpcClient(),
      sendRequest: async (method) => {
        if (method === 'agentSession.modelCatalog') {
          const models = (await catalog.promise).map((id) => ({ id }))
          return { id: 'list', ok: true, result: { origin: 'probe', models } }
        }
        return {
          id: 'launch',
          ok: true,
          result: {
            worktreeId: 'wt',
            outcome: {
              kind: 'structured',
              sessionId: 'new',
              handle: 'agent-session:new',
              tabId: 'agent-session:new'
            },
            receipt: {
              mode: 'structured',
              preferred: 'structured',
              reason: 'user_default',
              detail: 'Started chat.'
            },
            prompt: { delivery: 'submit', outcome: 'journaled', messageId: 'msg' }
          }
        }
      }
    },
    hostCapabilities: ['agent.launch.v2', 'agent.launch.replay-required.v1'],
    worktreeId: 'wt',
    agent: 'claude',
    options: { agentPrompt: 'Review', sessionOptions: { model: 'opus' } },
    lock: 'launch',
    pendingSelectionRef,
    fetchSessionTabs: async () => {},
    getSessionTabs: () => [],
    showToast: () => {},
    reportCreateFailure: () => {},
    setCreateError: () => {}
  })
  return { pendingSelectionRef, catalog, done }
}

it.each([true, false])(
  'keeps a chat chosen during model verification (available: %s)',
  async (available) => {
    const { pendingSelectionRef, catalog, done } = startCommand()
    pendingSelectionRef.current = { kind: 'tab', tabId: 'chat-b' }
    catalog.resolve(available ? ['opus'] : [])
    await done
    const snapshot = resolveLaunchedSelection(pendingSelectionRef.current, [
      {
        type: 'agent-session',
        id: 'agent-session:new',
        sessionId: 'new',
        title: 'Review',
        agent: 'claude',
        isActive: false
      }
    ])
    expect(snapshot).toEqual({ selection: { kind: 'tab', tabId: 'chat-b' }, landed: null })
  }
)

it('tracks the launched session when the selection is unchanged', async () => {
  const { pendingSelectionRef, catalog, done } = startCommand()
  catalog.resolve(['opus'])
  await done
  expect(pendingSelectionRef.current).toMatchObject({
    kind: 'launched',
    surface: { sessionId: 'new' }
  })
})

it('clears an unanswered launch when the model is unavailable', async () => {
  const { pendingSelectionRef, catalog, done } = startCommand()
  catalog.resolve([])
  await done
  expect(pendingSelectionRef.current).toBeNull()
})
