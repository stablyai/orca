import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import {
  LEAF_ID,
  SECOND_TAB_ID,
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
const COMPOSER = `\x1b[H\x1b[2J\x1b]0;✳ Claude Code\x07\x1b[20;1H${[RULE, '❯ ', RULE].join('\r\n')}`
// The pane launched under LAUNCH_KEY and moved to PANE_KEY; its mod keeps posting LAUNCH_KEY.
const LAUNCH_KEY = `${SECOND_TAB_ID}:${LEAF_ID}`
const IDENTITY = { paneKey: LAUNCH_KEY, sessionId: 'session-1', instanceId: 'mod-1' }

async function queueMailWithSubagentInView() {
  vi.useFakeTimers()
  const now = Date.now()
  // A one-shot background agent already left the hook roster; only the view says it is open.
  const row: AgentStatusIpcPayload = {
    paneKey: PANE_KEY,
    terminalHandle: TERMINAL_HANDLE,
    connectionId: null,
    agentType: 'claude',
    state: 'done',
    prompt: '',
    receivedAt: now,
    stateStartedAt: now - 60_000,
    providerSession: { key: 'session_id', id: IDENTITY.sessionId }
  }
  agentHookServer.transferPaneAuthority(LAUNCH_KEY, PANE_KEY, PTY_ID, now, {
    authorityVerified: true
  })
  const rowsFor = (paneKey: string) => (paneKey === PANE_KEY ? [row] : [])
  vi.spyOn(agentHookServer, 'getStatusSnapshotForPane').mockImplementation(rowsFor)
  agentHookServer.claudeAgentViews.receive(
    { ...IDENTITY, action: 'register', keybindings: '', configDir: tmpdir() },
    { sameMachine: true }
  )
  agentHookServer.claudeAgentViews.receive({
    ...IDENTITY,
    action: 'observe',
    view: { agentId: 'a9de070bc47af3cd6', revision: 1 }
  })
  const db = createDatabase('orca-claude-open-subagent-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 120, rows: 40 },
    getAgentStatusSnapshotForPane: rowsFor
  })
  await runtime.listTerminals()
  runtime.onPtyData(PTY_ID, COMPOSER, 1)
  await runtime.serializeMainTerminalBuffer(PTY_ID)
  await vi.advanceTimersByTimeAsync(4_000)
  const run = createBoundRun(db, 'Handoff while a subagent transcript is open')
  const message = insertDirectRunMessage(db, run.id, 'Worker finished')
  const close = () => {
    db.close()
    agentHookServer.setStatusHooksEnabled(true)
    agentHookServer.claudeAgentViews.receive({ ...IDENTITY, action: 'end' })
    agentHookServer.returnPaneAuthority(LAUNCH_KEY, PTY_ID)
  }
  return { row, db, runtime, write, run, message, close }
}

describe('Claude open-subagent mail hold', () => {
  it('holds a wake while a subagent transcript is in view under a moved pane, then delivers once on return', async () => {
    const { db, runtime, write, run, message, close } = await queueMailWithSubagentInView()
    try {
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      // No time cap: the reported view stayed on the subagent for about 30 minutes.
      await vi.advanceTimersByTimeAsync(31 * 60_000)

      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'open-subagent' })
      expect(write).not.toHaveBeenCalled()
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      agentHookServer.claudeAgentViews.receive({
        ...IDENTITY,
        action: 'observe',
        view: { revision: 2 }
      })
      await vi.advanceTimersByTimeAsync(60_000)

      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
      expect(write.mock.calls.map(([, data]) => isMailboxPointer(data) || data)).toEqual([
        true,
        '\r'
      ])
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      close()
    }
  })

  // Neither view can change again (hooks refuse its posts; its mod's session is gone), so it can't hold.
  it.each([
    ['status hooks are off', () => agentHookServer.setStatusHooksEnabled(false)],
    [
      'the pane runs another Claude session',
      (row: AgentStatusIpcPayload) => {
        row.providerSession = { key: 'session_id', id: 'session-2' }
      }
    ]
  ])('delivers despite a reported subagent view when %s', async (_case, makeStale) => {
    const { row, db, runtime, write, run, message, close } = await queueMailWithSubagentInView()
    try {
      makeStale(row)
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(60_000)

      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
      expect(write.mock.calls.map(([, data]) => isMailboxPointer(data) || data)).toEqual([
        true,
        '\r'
      ])
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      close()
    }
  })
})
