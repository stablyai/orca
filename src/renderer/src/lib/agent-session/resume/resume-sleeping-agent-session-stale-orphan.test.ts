import { afterEach, describe, expect, it } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { getProviderSessionClaimKey } from '../../../../../shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  setWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { resumeSleepingAgentSessionsForWorktree } from './resume-sleeping-agent-session'

const initialAppStoreState = useAppStore.getState()
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = makePaneKey('tab-1', LEAF_ID)
const THIRTY_ONE_MINUTES = 31 * 60_000

function staleRecord(
  overrides: Partial<SleepingAgentSessionRecord> = {}
): SleepingAgentSessionRecord {
  return {
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'sess-1' },
    prompt: 'finish the task',
    state: 'working',
    origin: 'quit',
    capturedAt: 1 + THIRTY_ONE_MINUTES,
    updatedAt: 1,
    ...overrides
  }
}

function terminalTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'shell',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

/** Sweeps wt-1 while a live pane claims the record's conversation; returns what is left of it. */
function sweepUnderSkippedClaim(
  record: SleepingAgentSessionRecord,
  tabs: readonly TerminalTab[]
): SleepingAgentSessionRecord | undefined {
  useAppStore.setState({
    tabsByWorktree: {
      'wt-1': tabs.filter((tab) => tab.worktreeId === 'wt-1'),
      'wt-2': tabs.filter((tab) => tab.worktreeId === 'wt-2')
    },
    sleepingAgentSessionsByPaneKey: { [record.paneKey]: record }
  })
  const launched = resumeSleepingAgentSessionsForWorktree('wt-1', {
    suppressNavigation: true,
    skipClaimKeys: new Set([getProviderSessionClaimKey(record)])
  })
  expect(launched).toBe(0)
  return useAppStore.getState().sleepingAgentSessionsByPaneKey[record.paneKey]
}

describe('stale sleeping records whose conversation is claimed by a live pane', () => {
  afterEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState(initialAppStoreState, true)
  })

  it('clears the record when no workspace has its tab (#23391)', () => {
    expect(sweepUnderSkippedClaim(staleRecord(), [terminalTab('tab-live', 'wt-1')])).toBeUndefined()
  })

  it.each([
    ['its tab still exists', staleRecord(), [terminalTab('tab-1', 'wt-1')]],
    ['its tab moved to another workspace', staleRecord(), [terminalTab('tab-1', 'wt-2')]],
    [
      'only its recorded tab id drifted',
      staleRecord({ tabId: 'tab-drifted' }),
      [terminalTab('tab-1', 'wt-1')]
    ],
    ['it is not stale', staleRecord({ capturedAt: 1 }), []],
    [
      'it belongs to a structured session',
      staleRecord({
        paneKey: makePaneKey(structuredAgentSessionTabId('sess-1'), LEAF_ID),
        tabId: structuredAgentSessionTabId('sess-1')
      }),
      []
    ]
  ])('keeps the record when %s', (_case, record, tabs) => {
    expect(sweepUnderSkippedClaim(record, tabs)).toBe(record)
  })

  it('keeps the record when another window shows its tab', () => {
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityForRenderer('wt-1', 'local')]: [
          { windowKey: 'win-tabs', tabIds: ['tab-1'] }
        ]
      }
    })
    const record = staleRecord()

    expect(sweepUnderSkippedClaim(record, [])).toBe(record)
  })
})
