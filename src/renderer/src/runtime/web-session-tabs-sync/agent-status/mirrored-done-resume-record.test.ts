import { describe, expect, it } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { ENV, LEAF_ID, NOW, WT } from '../testing/web-session-tabs-sync.test-fixture'
import { buildMirroredAgentStatusPatch } from './agent-status-patch'

const HOST_TAB_ID = 'host-tab-1'
const PANE_KEY = `${toWebTerminalSurfaceTabId(HOST_TAB_ID)}:${LEAF_ID}`
const SESSION = { key: 'session_id' as const, id: 'host-conversation' }

function hostFrame(
  state: AgentStatusEntry['state'],
  at: number,
  fields: Partial<AgentStatusEntry> = {}
): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${HOST_TAB_ID}::${LEAF_ID}`,
    title: 'Claude Code',
    parentTabId: HOST_TAB_ID,
    leafId: LEAF_ID,
    isActive: true,
    status: 'ready',
    terminal: 'term_claude',
    agentStatus: {
      state,
      prompt: 'fix the build',
      agentType: 'claude',
      paneKey: `${HOST_TAB_ID}:${LEAF_ID}`,
      worktreeId: WT,
      providerSession: SESSION,
      updatedAt: at,
      stateStartedAt: at,
      stateHistory: [],
      ...fields
    }
  }
}

describe('a mirrored pane idle after a turn', () => {
  // A host's Claude pane whose turn ended between two periodic captures.
  function applyFrame(
    store: ReturnType<typeof createTestStore>,
    frame: RuntimeMobileSessionTerminalClientTab | RuntimeMobileSessionTerminalClientTab[]
  ): void {
    const patch = buildMirroredAgentStatusPatch(
      store.getState(),
      [],
      Array.isArray(frame) ? frame : [frame],
      [],
      ENV,
      WT,
      new Set(),
      NOW
    )
    store.setState(patch ?? {})
  }

  function idleAfterTurn(): ReturnType<typeof createTestStore> {
    const store = createTestStore()
    applyFrame(store, hostFrame('working', NOW - 5_000))
    applyFrame(store, hostFrame('done', NOW - 1_000))
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('done')
    return store
  }

  // QA's case: the user quits (Ctrl+D, exit 0) and the pane's shell is back. The client sees no
  // shell foreground for a mirrored pane; only the host's frame says the user ended the session.
  it('forgets the session once the host marks its user ended it', () => {
    const store = idleAfterTurn()
    store.getState().captureAllSleepingAgentSessions('periodic')
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeDefined()

    // The host restates the same status, marked.
    applyFrame(store, hostFrame('done', NOW - 1_000, { resumeRetired: true }))
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()

    store.getState().captureAllSleepingAgentSessions('periodic')
    store.getState().captureAllSleepingAgentSessions('quit')
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
  })

  it('keeps a resume record of its session', () => {
    const store = idleAfterTurn()

    store.getState().captureAllSleepingAgentSessions('periodic')

    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject({
      agent: 'claude',
      providerSession: SESSION,
      connectionId: ENV,
      worktreeId: WT,
      prompt: ''
    })
  })

  // The pane's shell came back: its exit retired the record, and the agent's last status is stale.
  it('does not restore a record a witnessed exit cleared', () => {
    const store = idleAfterTurn()
    store.getState().captureAllSleepingAgentSessions('periodic')
    store.getState().setPaneForegroundAgent(PANE_KEY, { agent: null, shellForeground: true })
    store.getState().clearSleepingAgentSession(PANE_KEY)

    store.getState().captureAllSleepingAgentSessions('periodic')
    store.getState().captureAllSleepingAgentSessions('quit')

    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
  })

  // A fresher client status wins the pane's presentation, not the host's user-end mark.
  it('forgets it while a fresher client status holds the pane', () => {
    const store = idleAfterTurn()
    store.getState().captureAllSleepingAgentSessions('periodic')
    const statuses = store.getState().agentStatusByPaneKey
    const current = statuses.get(PANE_KEY)!
    store.setState({
      agentStatusByPaneKey: statuses.replace([[PANE_KEY, { ...current, updatedAt: NOW - 100 }]])
    })

    applyFrame(store, hostFrame('done', NOW - 500, { prompt: '', resumeRetired: true }))

    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.updatedAt).toBe(NOW - 100)
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.resumeRetired).toBe(true)
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
  })

  // The host's frame after a quit, as its projection builds it for a pane whose user typed
  // `claude` (no launch agent): it names the session but no agent.
  const typedQuitFrame = (fields: Partial<AgentStatusEntry> = {}) =>
    hostFrame('done', NOW - 500, {
      prompt: '',
      agentType: undefined,
      resumeRetired: true,
      ...fields
    })

  it('keeps a record of another session or another agent', () => {
    for (const fields of [
      { providerSession: { key: 'session_id' as const, id: 'other-conversation' } },
      { agentType: 'codex' as const }
    ]) {
      const store = idleAfterTurn()
      store.getState().captureAllSleepingAgentSessions('periodic')

      applyFrame(store, typedQuitFrame(fields))

      expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeDefined()
    }
  })

  it('keeps a fresher client conversation attested when the host retires another or sessionless one', () => {
    const config = { agentArgs: '--allow-all-tools', agentEnv: {} }
    const sessionA = { key: 'session_id' as const, id: 'copilot-a' }
    const sessionB = { key: 'session_id' as const, id: 'copilot-b' }
    const makeSaved = (providerSession: typeof sessionA) => ({
      paneKey: PANE_KEY,
      worktreeId: WT,
      agent: 'copilot' as const,
      providerSession,
      connectionId: ENV,
      prompt: 'fix the build',
      state: 'working' as const,
      capturedAt: NOW,
      updatedAt: NOW,
      launchConfig: config
    })
    const store = createTestStore()
    applyFrame(
      store,
      hostFrame('working', NOW, {
        agentType: 'copilot',
        providerSession: sessionB,
        launchAttested: true
      })
    )
    store.setState({ sleepingAgentSessionsByPaneKey: { [PANE_KEY]: makeSaved(sessionB) } })

    applyFrame(
      store,
      hostFrame('working', NOW - 1_000, {
        agentType: 'copilot',
        providerSession: sessionA,
        launchAttested: false
      })
    )
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.providerSession?.id).toBe(
      'copilot-b'
    )
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.launchAttested).toBe(true)
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]?.launchConfig).toEqual(config)

    applyFrame(
      store,
      hostFrame('working', NOW - 1_000, {
        agentType: 'copilot',
        providerSession: undefined,
        launchAttested: false
      })
    )
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.launchAttested).toBe(true)
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]?.launchConfig).toEqual(config)

    // Retirement asks about the conversation the host spoke of, even while the client keeps B.
    store.setState({ sleepingAgentSessionsByPaneKey: { [PANE_KEY]: makeSaved(sessionA) } })
    applyFrame(
      store,
      hostFrame('working', NOW - 1_000, {
        agentType: 'copilot',
        providerSession: sessionA,
        launchAttested: false
      })
    )
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.launchAttested).toBe(true)
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]?.providerSession.id).toBe(
      'copilot-a'
    )
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]?.launchConfig).toBeUndefined()

    // Matching conversation retirement behaves as before.
    store.setState({ sleepingAgentSessionsByPaneKey: { [PANE_KEY]: makeSaved(sessionB) } })
    applyFrame(
      store,
      hostFrame('working', NOW - 1_000, {
        agentType: 'copilot',
        providerSession: sessionB,
        launchAttested: false
      })
    )
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.launchAttested).toBe(false)
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]?.providerSession.id).toBe(
      'copilot-b'
    )
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]?.launchConfig).toBeUndefined()
  })
})
