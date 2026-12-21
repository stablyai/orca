import { describe, expect, it, vi } from 'vitest'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { paneSessionStub } from './test-fixtures/pane-session-stub'
import { buildPaneTransportOptions } from './pane-transport-options'
import type { ConnectPanePtySession } from './connect-pane-pty-session'

vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ paneForegroundAgentByPaneKey: {}, settings: undefined }) }
}))

const TAB_ID = toWebTerminalSurfaceTabId('host-tab-1')
const PANE_KEY = `${TAB_ID}:leaf-1`
// A WSL host's rows, and so its records, carry its relay's `wsl:<distro>` stamp.
const RECORD: SleepingAgentSessionRecord = {
  paneKey: PANE_KEY,
  worktreeId: 'wt',
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'saved-conversation' },
  connectionId: 'wsl:Ubuntu',
  prompt: '',
  state: 'done',
  capturedAt: 1,
  updatedAt: 1,
  origin: 'live'
}

function userOpenHint(
  executionHostId: string,
  record: SleepingAgentSessionRecord = RECORD,
  worktreeConnectionId: string | null = null
): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub answers every member the options read; the rest are no-op functions.
  const session = paneSessionStub({
    cacheKey: PANE_KEY,
    deps: {
      tabId: TAB_ID,
      worktreeId: 'wt',
      cwd: '/home/u/repo',
      isActiveRef: { current: true },
      isVisibleRef: { current: true }
    },
    pane: { leafId: 'leaf-1', terminal: { options: {} } },
    paneStartup: undefined,
    shellOverride: undefined,
    worktreeConnectionId,
    executionHostId,
    getSleepingRecordForPane: () => ({ paneKey: PANE_KEY, record })
  }) as unknown as ConnectPanePtySession
  return buildPaneTransportOptions(session).resumeHintForUserOpen?.()
}

describe('a mirrored pane’s user-open resume hint', () => {
  it('reads the pane’s execution host', () => {
    expect(userOpenHint('runtime:wsl%3Aubuntu')).toEqual({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'saved-conversation' }
    })
    expect(userOpenHint('runtime:wsl%3Adebian')).toBeUndefined()
  })

  it('reads the pane’s connection', () => {
    const record = { ...RECORD, connectionId: 'box' }
    expect(userOpenHint('ssh:box', record, 'box')).toBeDefined()
    expect(userOpenHint('ssh:box', record, 'other-box')).toBeUndefined()
  })
})
