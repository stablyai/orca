import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  GOOD_PANE,
  PANE,
  postHookEvent
} from '../../agent-hooks/server/testing/server.test-fixtures'
import { ipcMain } from 'electron'
import { registerAgentHookHandlers } from './agent-hooks'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {}
  }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

describe('agentStatus:getSnapshot after cold restart', () => {
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-snapshot-ended-'))
    handlers.clear()
    await agentHookServer.start({ env: 'production', userDataPath })
    agentHookServer.setTerminalPaneLifecycle({
      retireSavedRecord: () => undefined,
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true
    })
  })

  afterEach(() => {
    agentHookServer.stop()
    handlers.clear()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('omits ended providerSessionOnly rows hydrated from disk while keeping active rows', async () => {
    const exitedProcess = JSON.stringify({ pid: 4001, platform: process.platform, startTime: 'a' })
    const activeProcess = JSON.stringify({ pid: 4002, platform: process.platform, startTime: 'b' })
    const startSession = async (
      paneKey: string,
      tabId: string,
      sessionId: string,
      agentProcess: string
    ) => {
      for (const hookEventName of ['SessionStart', 'UserPromptSubmit']) {
        const res = await postHookEvent(
          agentHookServer,
          buildBody(
            {
              hook_event_name: hookEventName,
              source: 'startup',
              session_id: sessionId,
              prompt: 'work'
            },
            { paneKey, tabId, agentProcess }
          )
        )
        expect(res.status).toBe(204)
      }
    }

    await startSession(PANE, 'tab-1', 'session-exited', exitedProcess)
    await startSession(GOOD_PANE, 'tab-good', 'session-active', activeProcess)

    // User runs /exit in PANE; main writes an ended providerSessionOnly remnant to last-status.db.
    const exitRes = await postHookEvent(
      agentHookServer,
      buildBody(
        {
          hook_event_name: 'SessionEnd',
          reason: 'prompt_input_exit',
          session_id: 'session-exited'
        },
        { paneKey: PANE, tabId: 'tab-1', agentProcess: exitedProcess }
      )
    )
    expect(exitRes.status).toBe(204)

    // Cold restart: flush last-status.db and re-hydrate on a fresh startup.
    agentHookServer.stop()
    await agentHookServer.start({ env: 'production', userDataPath })

    // Unfiltered server snapshot keeps the retained identity for internal/transcript queries.
    const rawExited = agentHookServer.getStatusSnapshot().find((row) => row.paneKey === PANE)
    expect(rawExited?.providerSessionOnly).toBe(true)
    expect(agentHookServer.paneAgentIdentity(PANE)?.ended).toBe(true)

    registerAgentHookHandlers(ipcMain)
    const snapshot = z
      .array(z.looseObject({ paneKey: z.string() }))
      .parse(handlers.get('agentStatus:getSnapshot')?.())

    expect(snapshot.map((row) => row.paneKey)).toEqual([GOOD_PANE])
    expect(snapshot.find((row) => row.paneKey === PANE)).toBeUndefined()

    const filtered = z
      .array(z.looseObject({ paneKey: z.string() }))
      .parse(handlers.get('agentStatus:getSnapshot')?.({}, { tabIds: ['tab-good'] }))
    expect(filtered.map((row) => row.paneKey)).toEqual([GOOD_PANE])
    expect(handlers.get('agentStatus:getSnapshot')?.({}, { tabIds: [] })).toEqual([])
    expect(handlers.get('agentStatus:getSnapshot')?.({}, { tabIds: 'bad' })).toEqual([])

    const movedPane = 'tab-moved:22222222-2222-4222-8222-222222222222'
    agentHookServer.transferPaneAuthority(GOOD_PANE, movedPane, 'pty-good')
    const movedByOldTab = z
      .array(z.looseObject({ paneKey: z.string() }))
      .parse(handlers.get('agentStatus:getSnapshot')?.({}, { tabIds: ['tab-good'] }))
    expect(movedByOldTab.map((row) => row.paneKey)).toEqual([movedPane])
  })
})
