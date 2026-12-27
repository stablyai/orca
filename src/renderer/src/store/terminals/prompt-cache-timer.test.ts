import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isClaudeAgent } from '../../../../shared/agent-status/title/agent-title-identity'
import {
  canStartPromptCacheCountdown,
  getClaudeHookRestStartedAt,
  isLeadTurnEndedUnderChildWork,
  resolveTerminalPromptCacheTimerFromAgentStatus,
  shouldMarkPromptCacheRequestedOnWorkingTitle,
  type PromptCacheAgentStatus
} from './prompt-cache-timer'
import { resolveInitialTitleCacheTimerEntry } from '../../components/terminal-pane/titles/cache-timer-seeding'
import {
  getMostUrgentPromptCacheStartedAt,
  getPromptCacheCountdownForPane
} from '../../components/sidebar/workspace-card/activity/prompt-cache-timer-selection'

const PANE_KEY = makePaneKey('tab-claude', '11111111-1111-4111-8111-111111111111')
const OTHER_PANE_KEY = makePaneKey('tab-other', '22222222-2222-4222-8222-222222222222')
const CHAT_PANE_KEY = chatPaneKey('session-123')

function makeStatus(overrides: Partial<PromptCacheAgentStatus> = {}): PromptCacheAgentStatus {
  return {
    state: 'done',
    agentType: 'claude',
    prompt: 'reply with ok',
    stateStartedAt: 1000,
    updatedAt: 1500,
    ...overrides
  }
}

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('prompt cache timer state machine (#42556)', () => {
  it('deletes entries on null, skips redundant writes, and hides requested markers from selectors', () => {
    const initial = useAppStore.getState()
    initial.setCacheTimerStartedAt(PANE_KEY, null)
    expect(useAppStore.getState().cacheTimerByKey).toBe(initial.cacheTimerByKey)

    initial.setCacheTimerStartedAt(PANE_KEY, 'requested')
    const afterRequested = useAppStore.getState().cacheTimerByKey
    expect(afterRequested[PANE_KEY]).toBe('requested')
    expect(getPromptCacheCountdownForPane(PANE_KEY, afterRequested, 300_000)).toBeNull()
    expect(getMostUrgentPromptCacheStartedAt([{ id: 'tab-claude' }], afterRequested)).toBeNull()

    // Redundant requested write keeps object identity.
    useAppStore.getState().setCacheTimerStartedAt(PANE_KEY, 'requested')
    expect(useAppStore.getState().cacheTimerByKey).toBe(afterRequested)

    useAppStore.getState().setCacheTimerStartedAt(PANE_KEY, 42_000)
    const afterStart = useAppStore.getState().cacheTimerByKey
    expect(getPromptCacheCountdownForPane(PANE_KEY, afterStart, 300_000)).toEqual({
      startedAt: 42_000,
      ttlMs: 300_000
    })
    expect(getMostUrgentPromptCacheStartedAt([{ id: 'tab-claude' }], afterStart)).toBe(42_000)

    useAppStore.getState().setCacheTimerStartedAt(PANE_KEY, null)
    const afterClear = useAppStore.getState().cacheTimerByKey
    expect(PANE_KEY in afterClear).toBe(false)

    // Redundant clear keeps object identity.
    useAppStore.getState().setCacheTimerStartedAt(PANE_KEY, null)
    expect(useAppStore.getState().cacheTimerByKey).toBe(afterClear)
  })

  it('blocks idle edges without request evidence and clears leftovers on sessionBoundary', () => {
    expect(canStartPromptCacheCountdown(undefined)).toBe(false)
    expect(canStartPromptCacheCountdown(null)).toBe(false)
    expect(
      canStartPromptCacheCountdown(undefined, makeStatus({ sessionBoundary: true, prompt: '' }))
    ).toBe(false)
    expect(
      canStartPromptCacheCountdown(undefined, makeStatus({ commandOnly: true, state: 'working' }))
    ).toBe(false)
    expect(
      canStartPromptCacheCountdown(
        undefined,
        makeStatus({
          mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 2000 },
          prompt: ''
        })
      )
    ).toBe(false)

    expect(canStartPromptCacheCountdown('requested')).toBe(true)
    expect(canStartPromptCacheCountdown(5000, makeStatus())).toBe(false)
    expect(canStartPromptCacheCountdown(undefined, makeStatus())).toBe(true)

    // Blocking Claude hook flags reject countdown even when a prior `'requested'` marker exists.
    for (const blocked of [
      makeStatus({ sessionBoundary: true, prompt: '' }),
      makeStatus({ commandOnly: true, state: 'working' }),
      makeStatus({ restoredUnconfirmed: true }),
      makeStatus({ paneSleep: { ptyId: 'pty-1' } }),
      makeStatus({
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 2000 },
        prompt: ''
      })
    ]) {
      expect(canStartPromptCacheCountdown('requested', blocked)).toBe(false)
    }

    // Working-title request markers only apply to eligible Claude panes.
    for (const nonClaude of ['codex', 'gemini', 'opencode'] as const) {
      expect(
        shouldMarkPromptCacheRequestedOnWorkingTitle({
          title: '⠋ Working',
          activeHookStatus: makeStatus({ agentType: nonClaude, state: 'working' }),
          isClaudeTitle: isClaudeAgent
        })
      ).toBe(false)
    }
    expect(
      shouldMarkPromptCacheRequestedOnWorkingTitle({
        title: 'Codex working',
        isClaudeTitle: isClaudeAgent
      })
    ).toBe(false)
    for (const blocked of [
      makeStatus({ sessionBoundary: true, prompt: '' }),
      makeStatus({ commandOnly: true, state: 'working' }),
      makeStatus({ restoredUnconfirmed: true }),
      makeStatus({ paneSleep: { ptyId: 'pty-1' } }),
      makeStatus({
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 2000 },
        prompt: ''
      })
    ]) {
      expect(
        shouldMarkPromptCacheRequestedOnWorkingTitle({
          title: '⠋ Claude Code',
          activeHookStatus: blocked,
          isClaudeTitle: isClaudeAgent
        })
      ).toBe(false)
    }
    expect(
      shouldMarkPromptCacheRequestedOnWorkingTitle({
        title: '⠋ Claude Code',
        isClaudeTitle: isClaudeAgent
      })
    ).toBe(true)
    expect(
      shouldMarkPromptCacheRequestedOnWorkingTitle({
        title: 'Working',
        activeHookStatus: makeStatus({ state: 'working' }),
        isClaudeTitle: isClaudeAgent
      })
    ).toBe(true)

    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: PANE_KEY,
        entry: makeStatus({ sessionBoundary: true, prompt: '' }),
        current: 12_000
      })
    ).toBeNull()
    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: PANE_KEY,
        entry: makeStatus({ sessionBoundary: true, prompt: '' }),
        current: 'requested'
      })
    ).toBeNull()
    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: PANE_KEY,
        entry: makeStatus({ sessionBoundary: true, prompt: '' }),
        current: undefined
      })
    ).toBe('unchanged')
  })

  it('starts countdown when lead turn ends under child work and keeps it steady until a new lead turn', () => {
    const monitoring = makeStatus({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', stateStartedAt: 9_000 },
      stateStartedAt: 8_000
    })
    expect(isLeadTurnEndedUnderChildWork(monitoring)).toBe(true)
    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: PANE_KEY,
        entry: monitoring,
        current: 'requested'
      })
    ).toBe(9_000)

    const subagentWorking = makeStatus({
      state: 'working',
      mainAgent: { state: 'done', stateStartedAt: 9_000 },
      stateStartedAt: 8_500
    })
    expect(isLeadTurnEndedUnderChildWork(subagentWorking)).toBe(true)
    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: PANE_KEY,
        entry: subagentWorking,
        current: 9_000
      })
    ).toBe('unchanged')

    const legacyMonitoring = makeStatus({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: undefined,
      stateStartedAt: 7_500
    })
    expect(isLeadTurnEndedUnderChildWork(legacyMonitoring)).toBe(true)
    expect(getClaudeHookRestStartedAt(legacyMonitoring)).toBe(7_500)

    const midToolWorking = makeStatus({
      state: 'working',
      mainAgent: { state: 'working', stateStartedAt: 10_000 }
    })
    expect(isLeadTurnEndedUnderChildWork(midToolWorking)).toBe(false)
    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: PANE_KEY,
        entry: midToolWorking,
        current: 9_000
      })
    ).toBe('requested')

    // When child work finally finishes into `done`, keep the already-running countdown unchanged.
    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: PANE_KEY,
        entry: makeStatus({
          state: 'done',
          mainAgent: { state: 'done', stateStartedAt: 11_000 },
          stateStartedAt: 11_000
        }),
        current: 9_000
      })
    ).toBe('unchanged')
  })

  it('restores timers from hook evidence on reattach/toggle, uses local receipt clock for remote rows, and ignores invalid entries', () => {
    const promptedDone = makeStatus({
      state: 'done',
      mainAgent: { state: 'done', stateStartedAt: 20_000 }
    })
    expect(
      resolveInitialTitleCacheTimerEntry({
        rawTitle: '✳ Claude Code',
        allowInitialIdleSeed: true,
        existingEntry: undefined,
        activeHookStatus: promptedDone
      })
    ).toBe(20_000)

    // Bare idle title without hook request evidence must never start a countdown.
    expect(
      resolveInitialTitleCacheTimerEntry({
        rawTitle: '✳ Claude Code',
        allowInitialIdleSeed: true,
        existingEntry: undefined
      })
    ).toBeNull()

    // Hookless working reattach records request evidence only.
    expect(
      resolveInitialTitleCacheTimerEntry({
        rawTitle: '⠋ Claude Code',
        allowInitialIdleSeed: true,
        existingEntry: undefined
      })
    ).toBe('requested')

    // Unprompted session boundary never seeds on reattach.
    expect(
      resolveInitialTitleCacheTimerEntry({
        rawTitle: '✳ Claude Code',
        allowInitialIdleSeed: true,
        existingEntry: undefined,
        activeHookStatus: makeStatus({ sessionBoundary: true, prompt: '' })
      })
    ).toBeNull()

    // Remote SSH uses stateObservedAt on done and updatedAt when child work holds the row working; mirrored rows prefer mirroredEvidenceReceivedAt.
    const remoteDone = makeStatus({
      connectionId: 'ssh:box',
      mainAgent: { state: 'done', stateStartedAt: 999_000 },
      stateObservedAt: 33_000,
      updatedAt: 34_000
    })
    expect(getClaudeHookRestStartedAt(remoteDone)).toBe(33_000)
    const remoteChildHeld = makeStatus({
      connectionId: 'ssh:box',
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', stateStartedAt: 999_000 },
      stateObservedAt: 10_000,
      updatedAt: 36_000
    })
    expect(getClaudeHookRestStartedAt(remoteChildHeld)).toBe(36_000)
    const mirroredDone = makeStatus({
      mirroredFromHostId: 'runtime:host-2',
      mainAgent: { state: 'done', stateStartedAt: 999_000 },
      mirroredEvidenceReceivedAt: 31_000,
      stateObservedAt: 998_000,
      updatedAt: 999_000
    })
    expect(getClaudeHookRestStartedAt(mirroredDone)).toBe(31_000)
    const mirroredFallback = makeStatus({
      mirroredFromHostId: 'runtime:host-2',
      mainAgent: { state: 'done', stateStartedAt: 999_000 },
      stateObservedAt: undefined,
      updatedAt: 35_000
    })
    expect(getClaudeHookRestStartedAt(mirroredFallback)).toBe(35_000)

    // Excluded states never change terminal timers.
    for (const excluded of [
      makeStatus({ restoredUnconfirmed: true }),
      makeStatus({ paneSleep: { ptyId: 'pty-1' } }),
      makeStatus({ commandOnly: true })
    ]) {
      expect(
        resolveTerminalPromptCacheTimerFromAgentStatus({
          paneKey: PANE_KEY,
          entry: excluded,
          current: undefined
        })
      ).toBe('unchanged')
    }
    expect(
      resolveTerminalPromptCacheTimerFromAgentStatus({
        paneKey: CHAT_PANE_KEY,
        entry: promptedDone,
        current: undefined
      })
    ).toBe('unchanged')

    // Atomic store commits sync Claude hook timers, and seedCacheTimersForIdleTabs avoids `:seed` keys.
    const store = useAppStore.getState()
    useAppStore.setState({
      tabsByWorktree: {
        wt: [
          makeTab({ id: 'tab-claude', worktreeId: 'wt', title: '✳ Claude Code' }),
          makeTab({ id: 'tab-other', worktreeId: 'wt', title: '✳ Claude Code' })
        ]
      }
    })
    let commits = 0
    const unsub = useAppStore.subscribe(() => {
      commits += 1
    })
    try {
      store.setAgentStatus(PANE_KEY, promptedDone, '✳ Claude Code', {
        updatedAt: 21_000,
        stateStartedAt: 20_000
      })
      expect(commits).toBe(1)
      expect(useAppStore.getState().cacheTimerByKey).toEqual({ [PANE_KEY]: 20_000 })

      store.setAgentStatus(
        OTHER_PANE_KEY,
        makeStatus({ sessionBoundary: true, prompt: '' }),
        '✳ Claude Code',
        { updatedAt: 21_000, stateStartedAt: 21_000 }
      )
      store.setAgentStatus(CHAT_PANE_KEY, promptedDone, 'Claude', {
        updatedAt: 21_000,
        stateStartedAt: 20_000
      })
      expect(useAppStore.getState().cacheTimerByKey).toEqual({ [PANE_KEY]: 20_000 })

      commits = 0
      store.setAgentStatus(
        PANE_KEY,
        makeStatus({ sessionBoundary: true, prompt: '' }),
        '✳ Claude Code',
        { updatedAt: 22_000, stateStartedAt: 22_000 }
      )
      expect(commits).toBe(1)
      expect(PANE_KEY in useAppStore.getState().cacheTimerByKey).toBe(false)

      const mirroredStatus = makeStatus({
        mirroredFromHostId: 'runtime:host-2',
        mirroredEvidenceReceivedAt: 23_000,
        stateObservedAt: 998_000,
        updatedAt: 999_000,
        mainAgent: { state: 'done', stateStartedAt: 999_000 }
      })
      store.updateAgentStatusState((s, changedPaneKeys) => {
        changedPaneKeys.add(OTHER_PANE_KEY)
        return {
          agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
            [OTHER_PANE_KEY, { ...mirroredStatus, paneKey: OTHER_PANE_KEY, stateHistory: [] }]
          ])
        }
      })
      expect(useAppStore.getState().cacheTimerByKey[OTHER_PANE_KEY]).toBe(23_000)

      commits = 0
      store.updateAgentStatusState((s, changedPaneKeys) => {
        changedPaneKeys.add(OTHER_PANE_KEY)
        return {
          agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[OTHER_PANE_KEY, null]])
        }
      })
      expect(commits).toBe(1)
      expect(OTHER_PANE_KEY in useAppStore.getState().cacheTimerByKey).toBe(false)

      // Local removeAgentStatus, dropAgentStatus, and switching agentType away from claude clear timers atomically in 1 commit.
      store.setAgentStatus(PANE_KEY, promptedDone, '✳ Claude Code', {
        updatedAt: 24_000,
        stateStartedAt: 20_000
      })
      expect(useAppStore.getState().cacheTimerByKey[PANE_KEY]).toBe(20_000)
      commits = 0
      store.removeAgentStatus(PANE_KEY)
      expect(commits).toBe(1)
      expect(PANE_KEY in useAppStore.getState().cacheTimerByKey).toBe(false)

      store.setAgentStatus(PANE_KEY, promptedDone, '✳ Claude Code', {
        updatedAt: 25_000,
        stateStartedAt: 20_000
      })
      expect(useAppStore.getState().cacheTimerByKey[PANE_KEY]).toBe(20_000)
      commits = 0
      store.dropAgentStatus(PANE_KEY)
      expect(commits).toBe(1)
      expect(PANE_KEY in useAppStore.getState().cacheTimerByKey).toBe(false)

      store.setAgentStatus(PANE_KEY, promptedDone, '✳ Claude Code', {
        updatedAt: 26_000,
        stateStartedAt: 20_000
      })
      expect(useAppStore.getState().cacheTimerByKey[PANE_KEY]).toBe(20_000)
      commits = 0
      store.setAgentStatus(
        PANE_KEY,
        makeStatus({ agentType: 'codex', state: 'working' }),
        'Codex',
        { updatedAt: 27_000, stateStartedAt: 27_000 }
      )
      expect(commits).toBe(1)
      expect(PANE_KEY in useAppStore.getState().cacheTimerByKey).toBe(false)
    } finally {
      unsub()
    }

    store.dropAgentStatus(PANE_KEY)
    store.setAgentStatus(PANE_KEY, promptedDone, '✳ Claude Code', {
      updatedAt: 28_000,
      stateStartedAt: 20_000
    })
    store.setAgentStatus(
      OTHER_PANE_KEY,
      makeStatus({ sessionBoundary: true, prompt: '' }),
      '✳ Claude Code',
      { updatedAt: 29_000, stateStartedAt: 29_000 }
    )
    useAppStore.setState({ cacheTimerByKey: {} })
    store.seedCacheTimersForIdleTabs()
    const seeded = useAppStore.getState().cacheTimerByKey
    expect(seeded).toEqual({ [PANE_KEY]: 20_000 })
    expect(Object.keys(seeded).some((k) => k.endsWith(':seed'))).toBe(false)
  })

  it('reconciles each staged transition inside transactAgentStatuses atomically', () => {
    const store = useAppStore.getState()
    const firstDone = makeStatus({
      state: 'done',
      mainAgent: { state: 'done', stateStartedAt: 20_000 },
      stateStartedAt: 20_000,
      updatedAt: 20_000
    })
    store.setAgentStatus(PANE_KEY, firstDone, '✳ Claude Code', {
      updatedAt: 20_000,
      stateStartedAt: 20_000
    })
    expect(useAppStore.getState().cacheTimerByKey[PANE_KEY]).toBe(20_000)

    let commits = 0
    const unsub = useAppStore.subscribe(() => {
      commits += 1
    })
    try {
      store.transactAgentStatuses((tx) => {
        expect(
          tx.apply({
            kind: 'status',
            paneKey: PANE_KEY,
            payload: makeStatus({
              state: 'working',
              mainAgent: { state: 'working', stateStartedAt: 25_000 },
              stateStartedAt: 25_000,
              updatedAt: 25_000
            }),
            terminalTitle: '⠋ Claude Code',
            timing: { updatedAt: 25_000, stateStartedAt: 25_000 }
          })
        ).toBe(true)
        expect(
          tx.apply({
            kind: 'status',
            paneKey: PANE_KEY,
            payload: makeStatus({
              state: 'done',
              mainAgent: { state: 'done', stateStartedAt: 30_000 },
              stateStartedAt: 30_000,
              updatedAt: 30_000
            }),
            terminalTitle: '✳ Claude Code',
            timing: { updatedAt: 30_000, stateStartedAt: 30_000 }
          })
        ).toBe(true)
      })
      expect(commits).toBe(1)
      expect(useAppStore.getState().cacheTimerByKey[PANE_KEY]).toBe(30_000)

      // Switching away from claude and back to a boundary inside one batch still clears the timer.
      commits = 0
      store.transactAgentStatuses((tx) => {
        expect(
          tx.apply({
            kind: 'status',
            paneKey: PANE_KEY,
            payload: makeStatus({
              agentType: 'codex',
              state: 'working',
              stateStartedAt: 35_000,
              updatedAt: 35_000
            }),
            terminalTitle: 'Codex',
            timing: { updatedAt: 35_000, stateStartedAt: 35_000 }
          })
        ).toBe(true)
        expect(
          tx.apply({
            kind: 'status',
            paneKey: PANE_KEY,
            payload: makeStatus({
              agentType: 'claude',
              sessionBoundary: true,
              prompt: '',
              state: 'done',
              stateStartedAt: 36_000,
              updatedAt: 36_000
            }),
            terminalTitle: '✳ Claude Code',
            timing: { updatedAt: 36_000, stateStartedAt: 36_000 }
          })
        ).toBe(true)
      })
      expect(commits).toBe(1)
      expect(PANE_KEY in useAppStore.getState().cacheTimerByKey).toBe(false)
    } finally {
      unsub()
    }
  })
})
