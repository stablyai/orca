import { expect, it, onTestFinished } from 'vitest'
import type { OrchestrationCrewSnapshot } from '../../../../shared/orchestration/orchestration-crew'
import { scopedCrewChange, TERMINAL_IDENTITY_CHANGE } from './crew-changes'
import { buildCrewSnapshot } from './crew-party-snapshot'
import { crewJoinFixture } from './crew-read-model-join.test-fixture'

const managing = (snapshot: OrchestrationCrewSnapshot) =>
  snapshot.sections.managing.map((row) => ({
    title: row.task?.title,
    openTarget: row.openTarget,
    sendAddress: row.sendAddress
  }))
const latest = (snapshot: OrchestrationCrewSnapshot) =>
  snapshot.sections.talkingWith.map((row) => row.latest?.preview)

function startCrew(assignBeforeBuild = false, wake = () => {}) {
  const crew = crewJoinFixture({ assignBeforeBuild })
  const { model, readDependencies } = crew
  onTestFinished(model.subscribe(wake, 'term_coord'))
  model.read('term_coord')
  const mount = (address = 'term_peer', wakeParty = () => {}) => {
    const stop = model.subscribe(wakeParty, address)
    onTestFinished(stop)
    return stop
  }
  const fresh = (address = 'term_peer') => buildCrewSnapshot(address, readDependencies())
  return { ...crew, fresh, mount }
}

it.each([true, false])(
  'shows a newly assigned worker when the coordinator first reads (subscribed: %s)',
  (subscribed) => {
    const crew = startCrew()
    crew.assignInPeerRun()
    if (subscribed) {
      crew.mount()
    }
    const expected = managing(crew.fresh())
    expect(expected.map((row) => row.title)).toEqual(['Peer work'])
    expect(managing(crew.model.read('term_peer'))).toEqual(expected)
  }
)

it('shows the worker when its coordinator was already mounted', () => {
  const crew = startCrew()
  crew.mount()
  crew.model.read('term_peer')
  crew.assignInPeerRun()
  const expected = managing(crew.fresh())
  expect(expected.map((row) => row.title)).toEqual(['Peer work'])
  expect(managing(crew.model.read('term_peer'))).toEqual(expected)
})

it.each([false, true])(
  'opens the rebound terminal for a joining coordinator (names refreshed: %s)',
  (refreshNames) => {
    const crew = startCrew(true)
    crew.rebind('term_helper', 'term_fresh')
    crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
    if (refreshNames) {
      crew.db.crewChanges.notify(
        scopedCrewChange(['names'], { paneKeys: new Set([crew.handles.get('term_coord')!]) })
      )
      crew.model.read('term_coord')
    }
    crew.mount()
    const expected = managing(crew.fresh())
    expect(expected[0]?.openTarget).toEqual({ kind: 'terminal', handle: 'term_fresh' })
    expect(managing(crew.model.read('term_peer'))).toEqual(expected)
  }
)

it('rechecks identity on subscription after an earlier unsubscribed read', () => {
  const crew = startCrew(true)
  expect(managing(crew.model.read('term_peer'))[0]?.openTarget).toEqual({
    kind: 'terminal',
    handle: 'term_helper'
  })
  crew.rebind('term_helper', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  crew.mount()
  const expected = managing(crew.fresh())
  expect(expected[0]?.openTarget).toEqual({ kind: 'terminal', handle: 'term_fresh' })
  expect(managing(crew.model.read('term_peer'))).toEqual(expected)
})

it('wakes a mounted coordinator when a terminal they show rebinds', () => {
  let woke = false
  const crew = startCrew(false, () => {
    woke = true
  })
  crew.rebind('term_worker', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  expect(woke).toBe(true)
  const expected = managing(crew.fresh('term_coord'))
  expect(expected[0]?.openTarget).toEqual({ kind: 'terminal', handle: 'term_fresh' })
  expect(managing(crew.model.read('term_coord'))).toEqual(expected)
})

it('shows the manager of a terminal spawned and assigned after the build', () => {
  const crew = startCrew()
  crew.handles.set('term_fresh', crew.handles.get('term_helper')!)
  crew.handles.delete('term_helper')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  crew.assignInPeerRun('term_fresh')
  let woke = false
  crew.mount('term_fresh', () => {
    woke = true
  })
  const expected = crew.fresh('term_fresh').sections.managedBy
  expect(expected[0]?.openTarget).toEqual({ kind: 'terminal', handle: 'term_peer' })
  expect(crew.model.read('term_fresh').sections.managedBy).toEqual(expected)
  crew.rebind('term_fresh', 'term_rebound')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  expect(woke).toBe(true)
})

it('wakes a newly mounted terminal after its second rebind even without an assignment', () => {
  const crew = startCrew()
  crew.rebind('term_helper', 'term_fresh')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  let woke = false
  crew.mount('term_fresh', () => {
    woke = true
  })
  crew.model.read('term_fresh')
  crew.rebind('term_fresh', 'term_rebound')
  crew.db.crewChanges.notify(TERMINAL_IDENTITY_CHANGE)
  expect(woke).toBe(true)
})

it('shows mail for a run created after the host cached the coordinator’s runs', () => {
  const crew = startCrew()
  expect(latest(crew.model.read('term_peer'))).toEqual([])
  const run = crew.db.createRun({
    objective: 'New peer run',
    coordinatorHandle: 'term_peer',
    coordinatorPaneKey: crew.handles.get('term_peer')!
  })
  crew.db.insertMessage({
    from: 'term_outbound',
    to: `run:${run.id}`,
    subject: 'Run mail',
    body: 'Ready to start'
  })
  crew.mount()
  const expected = latest(crew.fresh())
  expect(expected).toEqual(['Ready to start'])
  expect(latest(crew.model.read('term_peer'))).toEqual(expected)
})

it('refreshes skipped mail when a previously mounted coordinator returns', () => {
  const crew = startCrew()
  const stop = crew.mount()
  crew.db.insertMessage({ from: 'term_outbound', to: 'term_peer', subject: 'One', body: 'first' })
  expect(latest(crew.model.read('term_peer'))).toEqual(['first'])
  stop()
  crew.model.read('term_coord')
  crew.db.insertMessage({ from: 'term_outbound', to: 'term_peer', subject: 'Two', body: 'second' })
  crew.mount()
  const expected = latest(crew.fresh())
  expect(expected).toEqual(['second'])
  expect(latest(crew.model.read('term_peer'))).toEqual(expected)
})

it('removes a closed question from the coordinator’s first read after returning', () => {
  let woke = false
  const crew = startCrew(true, () => {
    woke = true
  })
  const dispatch = crew.seededDispatch!
  const task = crew.db.createTask({ runId: dispatch.run_id, spec: 'Helper work' })
  crew.db.updateTaskStatus(task.id, 'ready')
  const helper = crew.db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_grandchild',
    assigneePaneKey: crew.handles.get('term_grandchild'),
    creator: {
      kind: 'terminal',
      handle: 'term_helper',
      paneKey: crew.handles.get('term_helper')
    },
    maxDepth: 10
  })
  const helperMail = crew.db.insertMessage({
    runId: dispatch.run_id,
    from: `dispatch:${helper.id}`,
    to: `dispatch:${dispatch.id}`,
    subject: 'Helper report',
    body: 'New helper status'
  })
  const { question } = crew.db.createQuestion({
    runId: dispatch.run_id,
    dispatchId: dispatch.id,
    askerHandle: 'term_helper',
    question: 'Which branch should I use?'
  })
  const pending = (snapshot: OrchestrationCrewSnapshot) =>
    [...snapshot.sections.managing, ...snapshot.sections.talkingWith].flatMap((row) =>
      row.pendingQuestion ? [row.pendingQuestion.preview] : []
    )
  const stop = crew.mount()
  expect(pending(crew.model.read('term_peer'))).toEqual(['Which branch should I use?'])
  stop()
  crew.model.read('term_coord')
  woke = false
  expect(crew.db.closeQuestionsForDispatch(dispatch.id)).toEqual([question.message_id])
  expect(woke).toBe(false)
  expect(crew.db.getMessageById(helperMail.id)?.to_handle).toBe(`run:${dispatch.run_id}`)
  crew.mount()
  const expected = crew.fresh()
  expect(pending(expected)).toEqual([])
  expect(latest(expected)).toContain('New helper status')
  const shown = crew.model.read('term_peer')
  expect(pending(shown)).toEqual(pending(expected))
  expect(latest(shown)).toEqual(latest(expected))
})

it('updates a returning sender’s peer after unread helper mail moves to the run', () => {
  const crew = startCrew(true)
  const dispatch = crew.seededDispatch!
  crew.assignInPeerRun('term_grandchild', 'term_helper')
  const sender = 'term_outbound'
  const mail = crew.db.insertMessage({
    runId: dispatch.run_id,
    from: sender,
    to: `dispatch:${dispatch.id}`,
    subject: 'Status',
    body: 'Third-party report'
  })
  const peer = (snapshot: OrchestrationCrewSnapshot) =>
    snapshot.sections.talkingWith.find((row) => row.latest?.preview === 'Third-party report')
      ?.openTarget
  const stop = crew.mount(sender)
  expect(peer(crew.model.read(sender))).toEqual({ kind: 'terminal', handle: 'term_helper' })
  stop()
  crew.model.read('term_coord')
  expect(crew.db.closeQuestionsForDispatch(dispatch.id)).toEqual([])
  expect(crew.db.getMessageById(mail.id)?.to_handle).toBe(`run:${dispatch.run_id}`)
  crew.mount(sender)
  const expected = peer(crew.fresh(sender))
  expect(expected).toEqual({ kind: 'terminal', handle: 'term_peer' })
  expect(peer(crew.model.read(sender))).toEqual(expected)
})
