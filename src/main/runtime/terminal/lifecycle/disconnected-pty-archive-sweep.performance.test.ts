import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createDatabase,
  createRuntime,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import * as stablePaneIds from '#shared/workspace-layout/stable-pane-id'
import { closeTabFirst } from '../layout/bind-first-pane.test-fixture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Guards #49413: archive count alone cannot tell when a closed sleeper became an ordinary exit.
it('keeps the 128 ordinary archive cap when a graph drops a sleeper without a PTY exit', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1)
  const db = createDatabase('orca-archive-sweep-')
  try {
    const rows: AgentStatusIpcPayload[] = []
    const { runtime } = await createRuntime(db, { getAgentStatusSnapshotForPane: () => rows })
    const handle = runtime.parts.records.getTerminalHandleForPaneKey(PANE_KEY)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sleep lookup only reads the pane, timestamp, and stopped PTY.
    rows.push({
      paneKey: PANE_KEY,
      receivedAt: 1,
      paneSleep: { ptyId: PTY_ID }
    } as AgentStatusIpcPayload)
    const finishStop = runtime.parts.records.intentionalPtyStops.mark(
      PTY_ID,
      'reversible',
      'mailbox-incarnation'
    )
    await runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', {
      providerExitObserved: true
    })
    finishStop(true)
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [
        {
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          title: 'Codex',
          activeLeafId: LEAF_ID,
          layout: null
        }
      ],
      leaves: [
        { tabId: TAB_ID, worktreeId: WORKTREE_ID, leafId: LEAF_ID, paneRuntimeId: 1, ptyId: null }
      ]
    })
    expect(runtime.parts.resume.sleptAgentHandleForPane(PANE_KEY)).toBe(handle)

    const ended = Array.from({ length: 128 }, (_, index) => `ended-${index}`)
    for (const [index, id] of ended.entries()) {
      vi.setSystemTime(index + 2)
      runtime.parts.registry.registerPty(id, WORKTREE_ID, null)
      await runtime.parts.exits.onPtyExit(id, 0, undefined, { providerExitObserved: true })
    }
    function knownExited(id: string): boolean {
      let exited = false
      runtime.parts.ptyHost.subscribeToPtyExit(id, () => {
        exited = true
      })()
      return exited
    }
    expect([PTY_ID, ...ended].filter(knownExited)).toHaveLength(129)

    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      hasPty: () => false
    })
    const floating = `id:${FLOATING_TERMINAL_WORKTREE_ID}`
    const lookups = vi.spyOn(stablePaneIds, 'parsePaneKey')
    for (let sweep = 0; sweep < 5; sweep++) {
      await runtime.parts.queries.listTerminals(floating)
    }
    const unchangedLookups = lookups.mock.calls.filter(([key]) => key === PANE_KEY).length
    lookups.mockRestore()

    closeTabFirst(runtime, { worktreeId: WORKTREE_ID, tabId: TAB_ID })
    await runtime.parts.graph.syncWindowGraph(1, { tabs: [], leaves: [] })
    await runtime.parts.queries.listTerminals(floating)
    expect(knownExited(PTY_ID)).toBe(false)
    expect(ended.filter(knownExited)).toHaveLength(128)
    expect(unchangedLookups).toBe(0)
  } finally {
    db.close()
  }
})
