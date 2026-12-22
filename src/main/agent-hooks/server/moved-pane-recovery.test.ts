import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from './agent-hook-server'
import { buildBody, PANE, LEAF_1, LEAF_2, postHookEvent } from './testing/server.test-fixtures'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
const moved = `moved-tab:${LEAF_1}`
let root: string
let server: AgentHookServer
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'moved-pane-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})
afterEach(() => {
  server.stop()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

async function startCodex(transcript?: string, exported: string = PANE) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const payload = {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Continue',
    session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    turn_id: 'turn-1',
    transcript_path: transcript
  }
  const body = buildBody(payload, { paneKey: exported, tabId: exported.split(':')[0] })
  expect((await postHookEvent(server, body, '/hook/codex')).status).toBe(204)
  expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
}

function drag(from: string, to: string) {
  // Main commits the move, then the window announces the same addresses.
  server.transferPaneAuthority(from, to, 'pty-1', Date.now(), { authorityVerified: true })
  server.transferPaneAuthority(from, to, 'pty-1')
}

const lastTab = `last-tab:${LEAF_1}`
it.each([
  ['two drags', lastTab, 'idle'],
  ['two drags', lastTab, 'reading'],
  ['away and back', PANE, 'reading'],
  ['exported key first', lastTab, 'idle'],
  ['empty source', PANE, 'idle'],
  ['startup repair', PANE, 'idle', `tab-1:${LEAF_2}`],
  ['saved alias', PANE, 'idle', lastTab],
  ['stale fence', PANE, 'idle', lastTab],
  ['another alias first', PANE, 'idle', lastTab],
  ['follower or early terminal report', PANE, 'idle', lastTab]
])(
  'delivers one transcript-only limit after %s to %s while %s',
  async (route, destination, phase, exported?: string) => {
    const path = join(root, 'rollout.jsonl')
    writeFileSync(path, '')
    if (route === 'stale fence') {
      server['restartedStatusLaunchTokenHashByPaneKey'].set(PANE, { hash: 'a'.repeat(64) })
    } else if (route === 'another alias first') {
      drag(moved, PANE)
    } else if (exported) {
      server.ingestTerminalStatus({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        ptyId: 'pty-1',
        payload: { agentType: 'codex', state: 'working', prompt: 'from terminal' }
      })
    }
    if (exported) {
      const authorityVerified = route !== 'saved alias'
      server.transferPaneAuthority(exported, PANE, 'pty-1', 5, { authorityVerified })
    }
    await startCodex(path, exported)
    if (exported) {
      expect(server.getStatusSnapshotForPane(exported)).toEqual([])
      expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('Continue')
      const alias = { legacyPaneKey: exported, stablePaneKey: PANE, ptyId: 'pty-1', updatedAt: 5 }
      expect(server['getPersistedPaneKeyAliases']()).toContainEqual(alias)
    }
    const ends: string[] = []
    server.subscribeEnrichedStatus((row) => {
      if (row.payload.state === 'done') {
        ends.push(row.paneKey)
      }
    })
    const payload = {
      type: 'task_complete',
      turn_id: 'turn-1',
      error: { message: "You've hit your usage limit.", codex_error_info: 'usage_limit_exceeded' }
    }
    appendFileSync(path, `${JSON.stringify({ type: 'event_msg', payload })}\n`)
    // Synchronous clock advances start the real file read without letting it resolve.
    vi.advanceTimersByTime(phase === 'reading' ? 1000 : 750)
    if (route === 'empty source') {
      server.transferPaneAuthority(moved, PANE)
    } else if (!exported) {
      drag(PANE, moved)
      if (route === 'exported key first') {
        server.transferPaneAuthority(PANE, destination, 'pty-1')
      }
      drag(moved, destination)
    }
    vi.advanceTimersByTime(phase === 'idle' ? 250 : 0)
    vi.useRealTimers()
    await vi.waitFor(() => expect(ends).toEqual([destination]))
    expect(server.getStatusSnapshotForPane(destination)[0]?.mainAgent?.failure?.error).toBe(
      'usage_limit_exceeded'
    )
    const usedMiddle = route === 'another alias first' || (!exported && route !== 'empty source')
    expect(server.resolvePaneAuthorityOwner(moved)).toBe(usedMiddle ? destination : moved)
    for (const key of [PANE, moved].filter((key) => key !== destination)) {
      expect(server.getStatusSnapshotForPane(key)).toEqual([])
    }
    expect(server['transcriptPollScheduler'].peek(destination)).toBeUndefined()
  }
)

it('does not create a poll when a working pane without a rollout moves and returns', async () => {
  await startCodex()
  server.transferPaneAuthority(PANE, moved, 'pty-1')
  expect(server['transcriptPollScheduler'].peek(moved)).toBeUndefined()
  server.returnPaneAuthority(PANE, 'pty-1')
  expect(server['transcriptPollScheduler'].peek(PANE)).toBeUndefined()
  expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
})

it('ignores duplicate moves before the terminal posts its first hook', () => {
  drag(PANE, moved)
  drag(moved, lastTab)
  expect(server.resolvePaneAuthorityOwner(PANE)).toBe(lastTab)
  expect(server.resolvePaneAuthorityOwner(moved)).toBe(lastTab)
})
