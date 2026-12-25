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
  })

  it('returns only requested pane keys and follows a pane authority move', async () => {
    const movedPane = 'tab-moved:33333333-3333-4333-8333-333333333333'
    const post = async (paneKey: string, tabId: string, sessionId: string, pid: number) => {
      const agentProcess = JSON.stringify({
        pid,
        platform: process.platform,
        startTime: `s-${pid}`
      })
      for (const hookEventName of ['SessionStart', 'UserPromptSubmit']) {
        const res = await postHookEvent(
          agentHookServer,
          buildBody(
            {
              hook_event_name: hookEventName,
              source: 'startup',
              session_id: sessionId,
              prompt: 'w'
            },
            { paneKey, tabId, agentProcess }
          )
        )
        expect(res.status).toBe(204)
      }
    }
    await post(PANE, 'tab-1', 'session-1', 4101)
    await post(GOOD_PANE, 'tab-good', 'session-2', 4102)
    agentHookServer.transferPaneAuthority(PANE, movedPane, 'pty-1', 1_700_000_000_000, {
      authorityVerified: true
    })

    registerAgentHookHandlers(ipcMain)
    const getSnapshot = handlers.get('agentStatus:getSnapshot')
    const movedOnly = z
      .array(z.looseObject({ paneKey: z.string() }))
      .parse(getSnapshot?.({}, [PANE]))
    const deduped = z
      .array(z.looseObject({ paneKey: z.string() }))
      .parse(getSnapshot?.({}, [GOOD_PANE, 42, GOOD_PANE]))

    expect(movedOnly.map((row) => row.paneKey)).toEqual([movedPane])
    expect(deduped.map((row) => row.paneKey)).toEqual([GOOD_PANE])
  })
})
