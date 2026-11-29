import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { importRemoteOwnedItem } from './remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import { openRemoteRunLink, remoteServerPin } from './remote-run-links'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_g16',
  name: 'g16',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'
const open: OrchestrationDb[] = []

afterEach(() => {
  open.splice(0).forEach((db) => db.close())
})

/** A report sent by a worker on the paired server, imported here as mail delivery reads it. */
function importReport(
  payload: Record<string, unknown>,
  body = 'Error: Claude is not signed in.'
): string {
  return importReportMail(payload, body).body
}

function importReportMail(
  payload: Record<string, unknown>,
  body: string,
  options: { server?: OrchestrationWorkerServer; liveName?: string } = {}
) {
  const paired = options.server ?? SERVER
  const home = new OrchestrationDb(':memory:')
  const server = new OrchestrationDb(':memory:')
  open.push(home, server)
  const runId = home.createRun({
    objective: 'o',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  }).id
  const link = openRemoteRunLink(home, runId, paired)
  reserveRemotePlacement(home, {
    link,
    taskId: TASK,
    requestKey: 'key',
    create: { spec: 'work' },
    creator: { kind: 'system' }
  })
  const peerRunId = server.admitPeerRun({
    peerFingerprint: 'fp_home',
    peerRun: { runId, conversationId: link.conversation_id, label: 'home' }
  }).run_id
  server.createTask({ id: TASK, spec: 'work', runId: peerRunId })
  const dispatchId = createRootDispatch(server, TASK, 'term_worker').id
  recordRemoteStart(home, {
    conversationId: link.conversation_id,
    taskId: TASK,
    dispatchId,
    requestKey: 'key',
    peerRunId
  })
  const sent = server.insertMessage({
    from: 'term_worker',
    to: `run:${peerRunId}`,
    subject: 'Worker hit an error',
    body,
    type: 'escalation',
    payload: JSON.stringify({ dispatchId, ...payload }),
    runId: peerRunId,
    senderDispatchId: dispatchId
  })
  const items = server.db
    .prepare(
      `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
       WHERE dispatch_id = ? AND direction = 'to_home' ORDER BY sequence`
    )
    .all(link.conversation_id)
  // Twice, as a replay after a crash before the ack would: the second import changes nothing.
  for (const item of [...items, ...items]) {
    importRemoteOwnedItem(
      home,
      remoteServerPin(paired),
      {
        sequence: Number(item.sequence),
        messageId: String(item.messageId),
        kind: String(item.kind),
        payload: String(item.payload),
        conversationId: link.conversation_id
      },
      options.liveName === undefined ? undefined : { name: options.liveName }
    )
  }
  const mail = home.getMessageById(sent.id)!
  return { body: mail.body, payload: JSON.parse(mail.payload ?? '{}') }
}

it("names the paired server a worker's agent needs signing in on", () => {
  expect(importReport({ agent: 'claude', failureKind: 'notSignedIn' })).toBe(
    "Claude on g16 isn't signed in: run `claude auth login` there.\nError: Claude is not signed in."
  )
})

it('leaves every other report as the server wrote it', () => {
  expect(importReport({ agent: 'claude', failureKind: 'usageLimitReached' })).toBe(
    'Error: Claude is not signed in.'
  )
})

const STOPPED = 'Error: Claude never finished starting, so Orca stopped it.'

it('names the paired server, as this Orca calls it, where a start never finished', () => {
  const mail = importReportMail(
    { agent: 'claude', failureKind: 'hostStopped', computer: 'Mac' },
    `${STOPPED}\nIt was starting on Mac, and Orca couldn't tell why.`
  )
  expect(mail.body).toBe(`${STOPPED}\nIt was starting on g16, and Orca couldn't tell why.`)
  expect(mail.payload).toMatchObject({ failureKind: 'hostStopped', computer: 'g16' })
})

it('adds the paired server to a start-stopped report from an older server', () => {
  const mail = importReportMail({ agent: 'claude', failureKind: 'hostStopped' }, STOPPED)
  expect(mail.body).toBe(`It was starting on g16, and Orca couldn't tell why.\n${STOPPED}`)
  expect(mail.payload).toMatchObject({ computer: 'g16' })
})

it('names the paired server by its current name, falling back when that is blank', () => {
  const report = `${STOPPED}\nIt was starting on Mac, and Orca couldn't tell why.`
  const facts = { agent: 'claude', failureKind: 'hostStopped', computer: 'Mac' }
  // Renamed since it was paired: the live name wins over the stored one.
  expect(importReportMail(facts, report, { liveName: 'M4 Air' }).body).toContain(
    'It was starting on M4 Air, and'
  )
  expect(importReportMail(facts, report, { liveName: '  ' }).body).toContain(
    'It was starting on g16, and'
  )
  const unnamed = { ...SERVER, environmentId: 'env_blank', name: ' ' }
  expect(importReportMail(facts, report, { server: unnamed, liveName: '' }).body).toContain(
    'It was starting on env_blank, and'
  )
  // Two paired servers: each report names its own.
  const other = { ...SERVER, environmentId: 'env_mini', name: 'mini' }
  expect(importReportMail(facts, report, { server: other }).body).toContain(
    'It was starting on mini, and'
  )
})

it('names the paired server on one line, even when its name spans lines', () => {
  const facts = { agent: 'claude', failureKind: 'hostStopped', computer: 'Mac' }
  const report = `${STOPPED}\nIt was starting on Mac, and Orca couldn't tell why.`
  const mail = importReportMail(facts, report, { liveName: ' M4\n  Air ' })
  expect(mail.body).toBe(`${STOPPED}\nIt was starting on M4 Air, and Orca couldn't tell why.`)
  expect(mail.payload).toMatchObject({ computer: 'M4 Air' })
  expect(importReportMail(facts, report, { liveName: '\n\t' }).body).toContain(
    'It was starting on g16, and'
  )
})

it("says Orca couldn't tell why for an older server's report, whatever detail it carried", () => {
  for (const detail of ['', '   ', 'npm WARN deprecated fixture-package@1.0.0']) {
    const mail = importReportMail({ agent: 'claude', failureKind: 'hostStopped', detail }, STOPPED)
    expect(mail.body).toBe(`It was starting on g16, and Orca couldn't tell why.\n${STOPPED}`)
  }
})

it('renames only the report line, never the same words in a task title', () => {
  const title = 'Worker x hit an error while running task "It was starting on Mac. fix copy".'
  const mail = importReportMail(
    { agent: 'claude', failureKind: 'hostStopped', computer: 'Mac' },
    `${title}\n${STOPPED}\nIt was starting on Mac, and Orca couldn't tell why.`
  )
  expect(mail.body).toBe(
    `${title}\n${STOPPED}\nIt was starting on g16, and Orca couldn't tell why.`
  )
})

it('renames the current and earlier report lines alike, leaving the agent details as they came', () => {
  const details = 'Details from the agent: fixture: adapter crashed during handshake'
  const facts = { agent: 'claude', failureKind: 'hostStopped', computer: 'Mac' }
  for (const line of [
    'It was starting on Mac.',
    "It was starting on Mac. Orca could not tell why it didn't finish.",
    "It was starting on Mac, and Orca couldn't tell why."
  ]) {
    expect(importReportMail(facts, `${STOPPED}\n${line}\n${details}`).body).toBe(
      `${STOPPED}\nIt was starting on g16, and Orca couldn't tell why.\n${details}`
    )
  }
})
