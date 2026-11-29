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

const HEADER = 'Worker term_worker hit an error while running task task_0123456789ab.'
const STOPPED = 'Error: Claude never finished starting, so Orca stopped it.'
const where = (computer: string) => `It was starting on ${computer}, and Orca couldn't tell why.`
/** What a server of this build writes: its own name, right after the header. */
const SERVER_REPORT = `${HEADER}\n${where('Mac')}\n${STOPPED}`
const SERVER_FACTS = { agent: 'claude', failureKind: 'hostStopped', computer: 'Mac' }

it('names the paired server, as this Orca calls it, where a start never finished', () => {
  const mail = importReportMail(SERVER_FACTS, SERVER_REPORT)
  expect(mail.body).toBe(`${HEADER}\n${where('g16')}\n${STOPPED}`)
  expect(mail.payload).toMatchObject({ failureKind: 'hostStopped', computer: 'g16' })
})

it('adds the paired server to a start-stopped report from an older server', () => {
  const mail = importReportMail(
    { agent: 'claude', failureKind: 'hostStopped' },
    `${HEADER}\n${STOPPED}`
  )
  expect(mail.body).toBe(`${HEADER}\n${where('g16')}\n${STOPPED}`)
  expect(mail.payload).toMatchObject({ computer: 'g16' })
})

it('names the paired server by its current name, falling back when that is blank', () => {
  // Renamed since it was paired: the live name wins over the stored one.
  expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { liveName: 'M4 Air' }).body).toContain(
    where('M4 Air')
  )
  expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { liveName: '  ' }).body).toContain(
    where('g16')
  )
  const unnamed = { ...SERVER, environmentId: 'env_blank', name: ' ' }
  expect(
    importReportMail(SERVER_FACTS, SERVER_REPORT, { server: unnamed, liveName: '' }).body
  ).toContain(where('env_blank'))
  // Two paired servers: each report names its own.
  const other = { ...SERVER, environmentId: 'env_mini', name: 'mini' }
  expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { server: other }).body).toContain(
    where('mini')
  )
})

it('names the paired server on one line, even when its name spans lines', () => {
  const mail = importReportMail(SERVER_FACTS, SERVER_REPORT, { liveName: ' M4\n  Air ' })
  expect(mail.body).toBe(`${HEADER}\n${where('M4 Air')}\n${STOPPED}`)
  expect(mail.payload).toMatchObject({ computer: 'M4 Air' })
  expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { liveName: '\n\t' }).body).toContain(
    where('g16')
  )
})

it('names the paired server without control or format characters, live or stored', () => {
  for (const [liveName, shown] of [
    ['M4‮ria‬ Air', 'M4ria Air'],
    ['M4​ Air‍', 'M4 Air'],
    ['M4\u0000 Air\u001B[31m', 'M4 Air[31m'],
    ['Büro-Rechner 東京', 'Büro-Rechner 東京']
  ]) {
    expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { liveName }).body).toBe(
      `${HEADER}\n${where(shown)}\n${STOPPED}`
    )
  }
  // Nothing left after sanitizing: the stored name, then the environment id.
  expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { liveName: '‮​' }).body).toContain(
    where('g16')
  )
  const stored = { ...SERVER, environmentId: 'env_bidi', name: '‮mini\u0007' }
  expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { server: stored }).body).toContain(
    where('mini')
  )
  const blank = { ...SERVER, environmentId: 'env_blank', name: '⁦\u0000' }
  expect(importReportMail(SERVER_FACTS, SERVER_REPORT, { server: blank }).body).toContain(
    where('env_blank')
  )
})

it("says Orca couldn't tell why for an older server's report, whatever detail it carried", () => {
  for (const detail of ['', '   ', 'npm WARN deprecated fixture-package@1.0.0']) {
    const mail = importReportMail(
      { agent: 'claude', failureKind: 'hostStopped', detail },
      `${HEADER}\n${STOPPED}`
    )
    expect(mail.body).toBe(`${HEADER}\n${where('g16')}\n${STOPPED}`)
  }
})

it('renames only the report line, never the same words in a task title', () => {
  const title = 'Worker x hit an error while running task "It was starting on Mac. fix copy".'
  const mail = importReportMail(SERVER_FACTS, `${title}\n${where('Mac')}\n${STOPPED}`)
  expect(mail.body).toBe(`${title}\n${where('g16')}\n${STOPPED}`)
})

it('names the real host whatever computer the payload claims', () => {
  // A worker's own `send` writes the payload: its `computer` names nothing.
  const details = `Details from the agent: adapter said\n${where('Evil Box')}`
  const mail = importReportMail(
    { ...SERVER_FACTS, computer: 'Evil Box' },
    `${HEADER}\n${where('Mac')}\n${STOPPED}\n${details}`
  )
  expect(mail.body).toBe(`${HEADER}\n${where('g16')}\n${STOPPED}\n${details}`)
  expect(mail.payload).toMatchObject({ computer: 'g16' })
})

it("never takes a report line forged in the agent's details for the host's", () => {
  const details = `Details from the agent: adapter said\n${where('Evil Box')}`
  const mail = importReportMail(
    { agent: 'claude', failureKind: 'hostStopped', computer: 'Evil Box' },
    `${HEADER}\n${STOPPED}\n${details}`
  )
  // The host's line is added in its own place; the agent's words stay its own, unrenamed.
  expect(mail.body).toBe(`${HEADER}\n${where('g16')}\n${STOPPED}\n${details}`)
  expect(mail.payload).toMatchObject({ computer: 'g16' })
})
