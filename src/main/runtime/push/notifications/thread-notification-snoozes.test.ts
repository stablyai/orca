import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import {
  endThreadSnoozeOnNews,
  isPhoneFinishSnoozed,
  setThreadNotificationSnooze,
  standingRequests,
  threadSnoozeState
} from './thread-notification-snoozes'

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
const now = 1_800_000_000_000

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
  vi.useFakeTimers({ now })
  ui = {
    threadNotificationSnoozes: {
      [pane]: {
        until: now + HOUR,
        revision: 1,
        setAt: now - HOUR,
        requests: ['terminal:earlier'],
        sentAt: now - 2 * HOUR,
        ...thread
      }
    }
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a snooze another computer set', () => {
  it('stays with its own session when another one runs in the pane', () => {
    const finish = (provider: string) => ({ state: 'done' as const, agent: 'claude', provider })
    expect(isPhoneFinishSnoozed(store, pane, finish('session-2'))).toBe(false)
    expect(isPhoneFinishSnoozed(store, pane, finish('session-1'))).toBe(true)
  })

  it('outlasts a question until it has stood, by when it was first seen', () => {
    vi.setSystemTime(now + 2900)
    // The agent already waited on something else when this was asked.
    const asked = row({ stateStartedAt: now - 2 * HOUR, interactivePrompt: 'Allow rm?' })
    expect(endThreadSnoozeOnNews(store, asked, () => now)).toHaveLength(1)
    expect(saved()).toMatchObject({ until: now + HOUR })
    vi.setSystemTime(now + 3000)
    expect(endThreadSnoozeOnNews(store, asked, () => now)).toEqual([])
    expect(saved()).toMatchObject({ cleared: true, returnedAt: now })
  })

  it('knows what already waited by the names this host gives it', () => {
    const snooze = { ...thread, sentAt: now, remainingMs: HOUR, requests: ['state:title'] }
    const waiting = row({ stateStartedAt: now - HOUR, interactivePrompt: 'Allow rm?' })
    const change = { paneKey: pane, revision: 2, snooze }
    setThreadNotificationSnooze(store, change, { standing: standingRequests(waiting) })
    vi.setSystemTime(now + 10_000)
    expect(endThreadSnoozeOnNews(store, waiting, () => now)).toEqual([])
    expect(saved()).not.toHaveProperty('cleared')
    endThreadSnoozeOnNews(store, { ...waiting, interactivePrompt: 'Allow mv?' }, () => now)
    expect(saved()).toHaveProperty('cleared')
  })

  it('hears a question the sender had not seen when it snoozed', () => {
    const asked = row({ stateStartedAt: now - 500, interactivePrompt: 'Allow rm?' })
    const snooze = { ...thread, sentAt: now - HOUR, remainingMs: HOUR }
    const change = { paneKey: pane, revision: 2, snooze }
    setThreadNotificationSnooze(store, change, { standing: standingRequests(asked) })
    expect(
      isPhoneFinishSnoozed(store, pane, { state: 'waiting', requests: standingRequests(asked) })
    ).toBe(false)
  })

  it('alerts for a question that a snooze over an earlier one crossed on its way', () => {
    const asked = row({ stateStartedAt: now - 500, interactivePrompt: 'Allow mv?' })
    const snooze = {
      ...thread,
      sentAt: now - HOUR,
      remainingMs: HOUR,
      requests: ['terminal:first']
    }
    const standing = standingRequests(asked)
    setThreadNotificationSnooze(store, { paneKey: pane, revision: 2, snooze }, { standing })
    expect(isPhoneFinishSnoozed(store, pane, { state: 'waiting', requests: standing })).toBe(false)
  })

  it('knows a question that already stood, however its sender named it', () => {
    const standing = row({ stateStartedAt: now - 90 * 60 * 1000 })
    expect(threadSnoozeState(saved(), thread, standing, now)).toEqual({ until: now + HOUR })
  })

  it('is left alone by another session in the pane, also one that has no name yet', () => {
    const other = { providerSession: { key: 'session_id' as const, id: 'session-2' } }
    vi.setSystemTime(now + 3000)
    endThreadSnoozeOnNews(store, row(other), () => now)
    endThreadSnoozeOnNews(store, row({ providerSession: undefined }), () => now)
    expect(saved()).not.toHaveProperty('cleared')
  })
})
