import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { endThreadSnoozeOnNews, threadSnoozeState } from './thread-notification-snoozes'

const pane = 'tab-1:leaf-1'
const thread = { agent: 'claude', provider: 'session-1' }
const HOUR = 60 * 60 * 1000

let ui: Partial<PersistedUIState>
const store = {
  getActivityMarkRecords: () => ui,
  getUI: undefined,
  updateUI: (updates: Partial<PersistedUIState>) => {
    ui = { ...ui, ...updates }
  }
}
const saved = () => ui.threadNotificationSnoozes?.[pane]
let now: number

const row = (fields: Partial<AgentStatusIpcPayload>): AgentStatusIpcPayload => ({
  paneKey: pane,
  worktreeId: 'repo::/work/a',
  connectionId: null,
  state: 'waiting',
  prompt: 'Fix it',
  agentType: 'claude',
  providerSession: { key: 'session_id', id: 'session-1' },
  receivedAt: now,
  stateStartedAt: now,
  ...fields
})

beforeEach(() => {
  now = Date.now()
  ui = {
    threadNotificationSnoozes: {
      [pane]: {
        until: now + HOUR,
        revision: 1,
        setAt: now - HOUR,
        sentAt: now - 2 * HOUR,
        ...thread
      }
    }
  }
})

describe('a snooze another computer set', () => {
  it('outlasts a question that a hook answers at once', () => {
    expect(endThreadSnoozeOnNews(store, row({}))).toBe(true)
    expect(saved()).toMatchObject({ until: now + HOUR })
    expect(endThreadSnoozeOnNews(store, row({ state: 'done' }), true)).toBe(false)
    expect(saved()).not.toHaveProperty('cleared')
  })

  it('ends on a question that stands, and says when', () => {
    endThreadSnoozeOnNews(store, row({}), true)
    expect(saved()).toMatchObject({ cleared: true, returnedAt: now })
  })

  it('knows a question that already stood, however its sender named it', () => {
    const standing = row({ stateStartedAt: now - 90 * 60 * 1000 })
    expect(threadSnoozeState(saved(), thread, standing, now)).toEqual({ until: now + HOUR })
  })

  it('is left alone by another session in the pane, also one that has no name yet', () => {
    const other = { providerSession: { key: 'session_id' as const, id: 'session-2' } }
    endThreadSnoozeOnNews(store, row(other), true)
    endThreadSnoozeOnNews(store, row({ providerSession: undefined }), true)
    expect(saved()).not.toHaveProperty('cleared')
  })
})
