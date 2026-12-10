import { expect, it, vi } from 'vitest'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { mainProcessState } from '../main-process-state'
import {
  clearMainWindowAgentStatusListeners,
  installMainWindowAgentStatusListeners
} from './main-window-agent-status'

type Listener = (row: EnrichedAgentHookEventPayload) => void
const hook = vi.hoisted((): { publish: Listener | null } => ({ publish: null }))
vi.mock('../../agent-hooks/server/agent-hook-server', () => ({
  agentHookServer: {
    setListener: (listener: typeof hook.publish) => {
      hook.publish = listener
    },
    setPaneStatusClearListener: () => {}
  }
}))
vi.mock('../main-process-state', () => ({
  mainProcessState: { mainWindow: { id: 1, isDestroyed: () => false }, core: { runtime: null } }
}))
vi.mock('../../window/dashboard-popout-window', () => ({ getDashboardPopoutWindow: () => null }))
vi.mock('./synthetic-title-runtime', () => ({ stopSyntheticTitleSpinnerTimer: () => {} }))

it('relays the message clock to the live window independently of the receipt and state clocks', () => {
  const send = vi.spyOn(getRuntimeDesktopSurface(), 'sendToWindow')
  installMainWindowAgentStatusListeners({
    window: mainProcessState.mainWindow!,
    onRecordAgentState: () => {}
  })
  try {
    hook.publish!({
      paneKey: 'tab:leaf',
      connectionId: null,
      payload: { state: 'working', prompt: 'Question', agentType: 'claude' },
      latestMessageAt: 42,
      receivedAt: 80,
      stateStartedAt: 60
    })
    expect(send.mock.calls.find(([, channel]) => channel === 'agentStatus:set')?.[2]).toMatchObject(
      {
        latestMessageAt: 42,
        receivedAt: 80,
        stateStartedAt: 60
      }
    )
  } finally {
    clearMainWindowAgentStatusListeners()
    send.mockRestore()
  }
})
