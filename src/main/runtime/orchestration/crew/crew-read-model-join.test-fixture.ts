import { fixture } from './crew-read-model.test-fixture'
import { CrewReadModel } from './crew-read-model'
import type { CrewIdentityRead, CrewReadDependencies } from './crew-read-dependencies'

export function crewJoinFixture(
  options: { assignBeforeBuild?: boolean; onRead?: () => void } = {}
) {
  const f = fixture()
  const { db, handles } = f
  const captures = new WeakMap<
    NonNullable<CrewReadDependencies['openIdentityRead']>,
    CrewIdentityRead
  >()
  const readDependencies = (previous?: CrewReadDependencies): CrewReadDependencies => {
    options.onRead?.()
    // Like the runtime reader, keep the previous frozen facts for status-only and names-only reads.
    const kept = previous?.openIdentityRead && captures.get(previous.openIdentityRead)
    const frozen = new Map(handles)
    const pane = (handle: string) => frozen.get(handle) ?? null
    const process = (handle: string) => (frozen.has(handle) ? `process:${handle}` : null)
    const identity: CrewIdentityRead = kept ?? {
      liveHandle: (handle) => frozen.has(handle),
      handleForPane: (key) => [...frozen].find(([, value]) => value === key)?.[0] ?? null,
      paneForHandle: pane,
      livePaneForHandle: pane,
      callerPaneForHandle: pane,
      processForHandle: process,
      callerProjection: (handle) => ({
        kind: 'terminal',
        handle,
        paneKey: pane(handle) ?? undefined,
        processIncarnation: process(handle) ?? undefined
      }),
      name: f.deps.name
    }
    const openIdentityRead = () => identity
    captures.set(openIdentityRead, identity)
    return { ...f.deps, openIdentityRead }
  }
  f.assign('term_worker')
  const run = db.createRun({
    objective: 'Peer run',
    coordinatorHandle: 'term_peer',
    coordinatorPaneKey: handles.get('term_peer')!
  })
  const assignInPeerRun = (handle = 'term_helper', creator = 'term_peer') => {
    const task = db.createTask({ runId: run.id, spec: 'Peer work', taskTitle: 'Peer work' })
    db.updateTaskStatus(task.id, 'ready')
    return db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: handle,
      assigneePaneKey: handles.get(handle),
      creator: { kind: 'terminal', handle: creator, paneKey: handles.get(creator) },
      maxDepth: 10
    })
  }
  const seededDispatch = options.assignBeforeBuild ? assignInPeerRun() : undefined
  const model = new CrewReadModel(readDependencies, (wake, _relevance, idle) =>
    db.crewChanges.subscribeWithIdle(wake, idle)
  )
  const rebind = (from: string, to: string) => {
    handles.set(to, handles.get(from)!)
    handles.delete(from)
  }
  return { db, handles, model, readDependencies, assignInPeerRun, rebind, seededDispatch }
}
