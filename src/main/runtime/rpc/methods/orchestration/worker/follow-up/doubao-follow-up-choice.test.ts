import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { chooseWorkerFollowUpPlacement } from './worker-follow-up-choice'

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
  vi.restoreAllMocks()
})

function fixture(session: object) {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValue({ id: 'fixture-worktree' } as never)
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' }, maxDepth: 10,
    taskSpec: 'Earlier fictional work', taskRunId: 'run_legacy_local',
    startOptions: { agent: 'doubao' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id, handle: 'term_closed_fixture', paneKey: 'tab_closed:fixture',
    processIncarnation: 'fixture-incarnation', worktreeId: 'fixture-worktree',
    effects: [], setupState: 'not_applicable', terminalOwnership: 'created'
  })
  const resource = db.getWorkerTerminalResourceByOwner(dispatch.id)!
  db.db.prepare('UPDATE worker_terminal_resources SET resume_session = ? WHERE id = ?')
    .run(JSON.stringify(session), resource.id)
  db.failWorkerStart(dispatch.id, 'dispatch_input', 'Fictional prior exit')
  db.requestWorkerTerminalRelease(dispatch.id)
  db.settleWorkerTerminalRelease(resource.id, dispatch.id)
  return () => chooseWorkerFollowUpPlacement(runtime, db, db.getDispatchContextById(dispatch.id)!,
    db.getWorkerTerminalResource(resource.id), { admit: () => {}, requested: () => {} })
}

const saved = {
  agent: 'doubao', providerSession: { key: 'session_id', id: 'fixture-saved-session' }, connectionId: null
}

describe('closed managed Doubao follow-up placement', () => {
  it('relaunches the adapter with the saved session and no earlier-work appendix or generic reopen', async () => {
    const choose = fixture(saved)
    expect(await choose()).toEqual({
      delivery: 'reopened', worktreeId: 'fixture-worktree', agent: 'doubao',
      startupEnv: { ORCA_DOUBAO_RESUME_SESSION_ID: 'fixture-saved-session' }
    })
  })

  it('replays the command the worker ran, so a named custom agent keeps its own wrapper', async () => {
    const choose = fixture({
      ...saved,
      launchConfig: {
        agentCommand: 'C:\\tools\\doubao wrapper.cmd',
        agentArgs: '',
        agentEnv: {}
      }
    })
    expect(await choose()).toEqual({
      delivery: 'reopened',
      worktreeId: 'fixture-worktree',
      agent: 'doubao',
      startupEnv: { ORCA_DOUBAO_RESUME_SESSION_ID: 'fixture-saved-session' },
      launchCommand: 'C:\\tools\\doubao wrapper.cmd'
    })
  })

  it.each([
    ['remote session', { ...saved, connectionId: 'fictional-remote' }],
    ['wrong provider key', { ...saved, providerSession: { key: 'other', id: 'fixture-saved-session' } }],
    ['empty session', { ...saved, providerSession: { key: 'session_id', id: '' } }],
    ['line-break session id', { ...saved, providerSession: { key: 'session_id', id: 'fixture-saved\nsession' } }]
  ])('starts fresh rather than resuming a %s', async (_label, session) => {
    const choose = fixture(session)
    const placement = await choose()
    expect(placement).toMatchObject({ delivery: 'started_fresh', agent: 'doubao' })
    expect(placement).not.toHaveProperty('startupEnv')
  })
})
