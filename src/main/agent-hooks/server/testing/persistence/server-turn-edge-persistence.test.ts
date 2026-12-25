import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import { GOOD_PANE, PANE } from '../server.test-fixtures'
import { holdSavedStatusLock, readSavedStatus } from './last-status.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: () => ({ nth_repo_added: 2 })
}))

// A restart that skips the quit flush (crash, relaunch) restores a reattached agent's turn from
// these rows, so a turn edge must reach disk without waiting for the 3-minute batched save, and
// only the edged pane's row is written ahead of the batch.
describe('saved agent status between batched saves', () => {
  let userDataPath: string
  let server: AgentHookServer
  const lastStatusPath = (): string => join(userDataPath, 'agent-hooks', 'last-status.json')
  const saved = (pane: string): { state?: string; prompt?: string } =>
    JSON.parse(readSavedStatus(lastStatusPath())).entries[pane]?.payload ?? {}
  const report = (pane: string, state: 'working' | 'done', prompt: string): void => {
    server.ingestTerminalStatus({ paneKey: pane, payload: { state, prompt, agentType: 'claude' } })
  }

  beforeEach(async () => {
    _internals.resetCachesForTests()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-turn-edge-persistence-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it.each([
    ['pane retirement', () => server.retirePaneAuthority(PANE)],
    ['process retirement', () => server.retireProcessAuthority(PANE)]
  ])(
    'saves a first report after %s on its own and leaves unrelated progress batched',
    (_label, retire) => {
      const send = (
        hookEventName: 'UserPromptSubmit' | 'Stop',
        launchToken: string,
        sessionId: string,
        state: 'working' | 'done',
        prompt: string
      ) =>
        server.ingestRemote(
          {
            paneKey: PANE,
            worktreeId: 'wt-1',
            source: 'claude',
            hookEventName,
            launchToken,
            providerSession: { key: 'session_id', id: sessionId },
            payload: { agentType: 'claude', state, prompt }
          },
          'ssh'
        )

      send('UserPromptSubmit', 'launch-a', '11111111-1111-4111-8111-111111111111', 'working', 'old')
      send('Stop', 'launch-a', '11111111-1111-4111-8111-111111111111', 'done', 'old')
      report(GOOD_PANE, 'working', 'first')
      vi.advanceTimersByTime(0)

      retire()
      vi.advanceTimersByTime(0)

      report(GOOD_PANE, 'working', 'pending')
      send(
        'UserPromptSubmit',
        'launch-b',
        '22222222-2222-4222-8222-222222222222',
        'working',
        'restarted'
      )
      vi.advanceTimersByTime(1_000)

      expect(saved(PANE).prompt).toBe('restarted')
      expect(saved(GOOD_PANE).prompt).toBe('first')
      vi.advanceTimersByTime(180_000)
      expect(saved(GOOD_PANE).prompt).toBe('pending')
    }
  )

  it('retries a failed batched save as a batch', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    report(PANE, 'working', 'turn one')
    report(GOOD_PANE, 'working', 'first')
    vi.advanceTimersByTime(0)
    report(GOOD_PANE, 'working', 'pending for the batch')
    report(PANE, 'done', 'turn one')
    vi.advanceTimersByTime(1_000)
    const release = holdSavedStatusLock(lastStatusPath())
    report(GOOD_PANE, 'working', 'still pending')
    vi.advanceTimersByTime(180_000)
    release()
    // A turn edge before the retry must not shrink it: the retry writes the whole batch.
    report(PANE, 'working', 'turn two')
    vi.advanceTimersByTime(5_000)
    expect(saved(GOOD_PANE).prompt).toBe('still pending')
    vi.restoreAllMocks()
  })
})
