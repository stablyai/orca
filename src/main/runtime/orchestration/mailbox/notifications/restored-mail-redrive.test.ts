// Regression: slow chat-host startup dropped restored-mail flags at 2 s and skipped cold-chat settlement.
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../db/orchestration-db'
import { offerMailToAnyAgent } from '../structured-pointer/restored-mail-admission'
import { RestoredMailRedrive } from './restored-mail-redrive'

const SESSION = testOrcaSessionId('9c8d7e6f-1a2b-4c3d-8e4f-5a6b7c8d9e0f')
const MAILBOX = `orca_session_id:${SESSION}`

afterEach(() => vi.useRealTimers())

it('keeps settles and taken across no-host rechecks, re-arms without starving earlier ticks, and expires cleanly', () => {
  vi.useFakeTimers()
  let hostUp = false
  const handles = ['dispatch:cold', 'dispatch:taken', 'dispatch:taken-cold']
  const delivered: [string, boolean][] = []
  const redrive = new RestoredMailRedrive({
    agent: (h) =>
      !hostUp
        ? 'no-host'
        : h === 'dispatch:taken'
          ? 'running'
          : h === 'dispatch:later'
            ? 'none'
            : 'cold',
    deliver: (handle, ordinary) => {
      delivered.push([handle, ordinary])
    },
    stopped: () => false,
    now: () => Date.now()
  })
  redrive.start(handles, new Set(['dispatch:cold', 'dispatch:taken-cold']))
  redrive.taken('dispatch:taken')
  redrive.taken('dispatch:taken-cold')
  vi.advanceTimersByTime(2_500)
  expect(delivered).toEqual([])

  hostUp = true
  redrive.start(handles)
  vi.advanceTimersByTime(1_800)
  redrive.start(['dispatch:later'])
  vi.advanceTimersByTime(200)
  expect(delivered).toEqual([
    ['dispatch:cold', false],
    ['dispatch:taken', true]
  ])

  delivered.length = 0
  hostUp = false
  redrive.start(['dispatch:never'], new Set(['dispatch:never']))
  vi.advanceTimersByTime(105_000)
  expect(delivered).toEqual([])
  expect(redrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('settles cold chat structured mail sends when the chat host installs after no-host rechecks expire', async () => {
  const rig = await createQueuedMessageTestRig({ sessionId: SESSION, restartable: true })
  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService()
  const { crew, mail } = runtime.parts
  onTestFinished(async () => {
    mail.mailPointerRepointScheduler.clear()
    runtime.stopRestoredMailRedrive()
    offerMailToAnyAgent(MAILBOX)
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  })
  await rig.host.flushAllStreamedEvents({ trigger: 'quit' })
  await rig.crashRestartHostFromDisk()
  const startsBefore = rig.starts.mock.calls.length
  const message = db.messages.insertMessage({ from: 'w', to: MAILBOX, subject: 's', body: 'b' })
  db.structuredMailSends.reserveStructuredMailSend({
    mailbox_handle: MAILBOX,
    message_id: message.id,
    session_id: SESSION,
    operation_id: '1800000000000-00000000000000000000000000000001',
    minted_at_ms: 1_800_000_000_000
  })
  db.inbox.markAsRead([message.id], { kind: 'session', sessionId: SESSION })

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  crew.setOrchestrationDb(db)
  vi.advanceTimersByTime(105_000)
  expect(mail.restoredMailRedrive.pending).toBe(0)

  setStructuredAgentSessionHost(rig.host)
  runtime.redriveRestoredStructuredMail()
  vi.advanceTimersByTime(2_500)
  vi.useRealTimers()
  await mail.orchestrationStructuredMailboxPointerDelivery.afterPass(MAILBOX, async () => {})
  expect(db.structuredMailSends.getStructuredMailSends(MAILBOX)).toEqual([])
  expect(rig.starts.mock.calls.length).toBe(startsBefore)
})
