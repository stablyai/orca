import { expect, it } from 'vitest'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import { withBoundPane } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { recoverRebootedTerminalTurns } from './rebooted-terminal-turns'

it('only continues the interrupted lead and restores a permission wait without input', async () => {
  const { runtime, store, session, spawn } = setupLayoutOwnerRuntime()
  Object.assign(store, { getWorktreeMeta: () => undefined, getAllWorktreeMeta: () => ({}) })
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  const worktreeId = WORKTREE_ID
  const rows: EnrichedAgentHookEventPayload[] = []
  const pane = (
    tabId: string,
    state: 'working' | 'waiting' | 'done',
    origin: 'live' | 'worktree-sleep' = 'live'
  ) => {
    const leafId = `11111111-1111-4111-8111-11111111111${rows.length}`
    const paneKey = `${tabId}:${leafId}`
    const providerSession = { key: 'session_id' as const, id: `session-${tabId}` }
    const payload = { agentType: 'codex' as const, state, prompt: 'review' }
    rows.push({
      paneKey,
      tabId,
      worktreeId,
      connectionId: null,
      receivedAt: 1,
      stateStartedAt: 1,
      restoredUnconfirmed: true,
      providerSession,
      payload
    })
    const next = withBoundPane(session(), { worktreeId, tabId, leafId, ptyId: `old-${tabId}` })
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...next,
      sleepingAgentSessionsByPaneKey: {
        ...next.sleepingAgentSessionsByPaneKey,
        [paneKey]: {
          paneKey,
          tabId,
          worktreeId,
          agent: 'codex',
          providerSession,
          prompt: 'review',
          state,
          origin,
          updatedAt: 1,
          capturedAt: 1
        }
      }
    })
  }
  pane('busy', 'working')
  pane('approval', 'waiting')
  pane('finished', 'done')
  pane('asleep', 'working', 'worktree-sleep')
  pane('survivor', 'working')
  pane('unknown', 'working')
  pane('fallback', 'working')
  spawn.mockImplementation(async ({ tabId }) => ({
    id: `new-${tabId}`,
    incarnationId: `process-${tabId}`,
    // A Codex launch may drop the resume arguments if the transcript is missing.
    resumeProviderSession:
      tabId === 'fallback' ? undefined : { key: 'session_id', id: `session-${tabId}` }
  }))
  const continued: unknown[] = []
  const ready = async (handle: string) => ({
    handle,
    satisfied: true,
    condition: 'tui-idle' as const,
    status: 'running' as const,
    exitCode: null
  })
  const { catalog, input, startupPrompts } = runtime.parts
  Object.assign(catalog, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]])
  })
  Object.assign(startupPrompts, { waitForFreshWorkerComposer: ready })
  Object.assign(input, {
    waitForTerminal: ready,
    sendTerminalAgentPrompt: async (
      handle: string,
      _prompt: string,
      options: { expectedBinding: { ptyId: string; processIncarnation: string } }
    ) => {
      const { ptyId, processIncarnation } = options.expectedBinding
      continued.push([runtime.parts.records.getTerminalPaneKey(handle), ptyId, processIncarnation])
      return { handle, accepted: true, bytesWritten: 1 }
    }
  })
  let enabled = false
  const host = {
    runtime,
    store: {
      getRepo: () => ({ connectionId: null }),
      getWorktreeMeta: () => undefined,
      getFolderWorkspace: () => undefined,
      getProjectGroups: () => [],
      getSettings: () => ({ nativeChatResumeWorkOnRestart: enabled })
    },
    probe: async (id: string) => (id === 'old-unknown' ? null : id === 'old-survivor')
  }
  const original = session()
  await recoverRebootedTerminalTurns(host, rows)
  expect(session()).toBe(original)
  enabled = true
  await Promise.all([
    recoverRebootedTerminalTurns(host, rows),
    recoverRebootedTerminalTurns(host, rows)
  ])
  const changed = Object.entries(session().terminalLayoutsByTabId)
    .filter(([tabId, layout]) => layout.ptyIdsByLeafId?.[layout.activeLeafId!] !== `old-${tabId}`)
    .map(([id]) => id)
  expect(changed.sort()).toEqual(['approval', 'busy', 'fallback'])
  expect(continued).toEqual([
    ['busy:11111111-1111-4111-8111-111111111110', 'new-busy', 'process-busy']
  ])
})
