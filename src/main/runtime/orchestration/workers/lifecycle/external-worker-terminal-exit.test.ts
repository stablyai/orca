import { rmSync } from 'node:fs'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  PTY_ID,
  temporaryDirectories
} from '../../mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { retainTerminalResourceInTransaction } from '../../db/worker-terminal/worker-terminal-retain'

const INCARNATION = 'mailbox-incarnation'
const ENDED = `${PTY_ID}:${INCARNATION}`

let db: OrchestrationDb
let runId: string
beforeEach(() => {
  db = createDatabase('orca-external-exit-')
  runId = db.runs.createRun({
    objective: 'external exit',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab:coord'
  }).id
})
afterEach(() => {
  db.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function worker(
  state: 'succeeded' | 'ready',
  terminalHandle: string,
  processIncarnation: string,
  ownership: 'external' | 'owned' = 'external'
): string {
  const task = db.tasks.createTask({ runId, spec: 'work' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 100,
    taskId: task.id,
    startOptions: {}
  })
  db.db
    .prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?')
    .run(state, dispatch.id)
  db.workerTerminals.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    worktreeId: '/workspace',
    terminalHandle,
    paneKey: null,
    processIncarnation,
    hostScope: null,
    ownership
  })
  return dispatch.id
}

const releaseState = (dispatchId: string) =>
  db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state

it('releases only settled external rows of the exact ended process, keeping output findable', async () => {
  const first = worker('succeeded', 'term_a', ENDED)
  const second = worker('succeeded', 'term_a', ENDED)
  const kept = {
    successor: worker('succeeded', 'term_a', 'pty-8:successor'),
    mismatchedPty: worker('succeeded', 'term_a', `pty-other:${INCARNATION}`),
    owned: worker('succeeded', 'term_b', ENDED, 'owned'),
    chat: worker('succeeded', 'structworker_chat', ENDED),
    active: worker('ready', 'term_a', ENDED)
  }
  const { runtime } = await createRuntime(db)
  await driveToLiveIdle(runtime)

  await runtime.parts.exits.onPtyExit(PTY_ID, 0, INCARNATION, { providerExitObserved: true })

  expect([first, second].map(releaseState)).toEqual(['released', 'released'])
  expect(Object.values(kept).map(releaseState)).toEqual(Array(5).fill('not_requested'))
  // Without a saved reference, worker-read refuses a released worker outright.
  expect(db.terminalArchives.getWorkerTerminalArchive(first)).toBeDefined()
  expect(db.terminalReleases.requestWorkerTerminalRelease(first)).toMatchObject({
    disposition: 'already_released'
  })
})

it('releases a settled external terminal kept open after its exact process exits', async () => {
  const dispatchId = worker('succeeded', 'term_kept', ENDED)
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
  db.db.exec('BEGIN IMMEDIATE')
  retainTerminalResourceInTransaction(db, resource.id, dispatchId)
  db.db.exec('COMMIT')
  expect(db.workerTerminals.getWorkerTerminalResource(resource.id)).toMatchObject({
    ownership_state: 'external',
    release_state: 'retained',
    retained_reason: 'user_requested'
  })

  const { runtime } = await createRuntime(db)
  await driveToLiveIdle(runtime)
  await runtime.parts.exits.onPtyExit(PTY_ID, 0, INCARNATION, { providerExitObserved: true })

  expect(releaseState(dispatchId)).toBe('released')
  expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId)?.content).toContain(
    'session_not_reported'
  )
})

it.each([
  ['sleeps', { stop: 'reversible' }],
  ['restarts with its conversation', { stop: 'replaced-resume' }],
  ['respawns in place', { options: { providerExitObserved: true, paneRespawning: true } }],
  ['loses its host', { options: { providerExitObserved: true, hostLost: true } }],
  ['ends without proof', { code: -1, options: {} }]
] as const)('keeps the row of a terminal that %s', async (_name, exit) => {
  const dispatchId = worker('succeeded', 'term_a', ENDED)
  const { runtime } = await createRuntime(db)
  await driveToLiveIdle(runtime)
  if ('stop' in exit) {
    runtime.parts.records.intentionalPtyStops.mark(PTY_ID, exit.stop, INCARNATION)
  }

  await runtime.parts.exits.onPtyExit(
    PTY_ID,
    'code' in exit ? exit.code : 0,
    INCARNATION,
    'options' in exit ? exit.options : { providerExitObserved: true }
  )

  expect(releaseState(dispatchId)).toBe('not_requested')
})
