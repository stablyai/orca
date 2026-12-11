import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { observeWorker, reconsiderWorkerRest } from './worker-presence-report'
import { QUIET_WAIT_NOTICE_AFTER_MS } from './worker-quiet-wait-notice'
import {
  HANDLE,
  QuietWaitHost,
  TURN_END,
  TURN_START,
  heldRow,
  leadWorkingRow
} from './worker-quiet-wait.test-fixture'

// A diagnostic shaped as an environment line: the shared redactor rewrites such lines.
const DIAGNOSTIC = 'NODE_ENV=production'
const SAID = `Tests: 3 passed.\n${DIAGNOSTIC}\nDone.`

describe('the words a worker rest stores', () => {
  let host: QuietWaitHost

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
  })

  afterEach(() => {
    host.close()
    vi.useRealTimers()
  })

  const reports = () =>
    host.db.db
      .prepare("SELECT body FROM messages WHERE type = 'escalation' ORDER BY sequence")
      .all()
      .map((row) => String(row.body))

  it.each([
    ['finished', 'live'],
    ['errored', 'live'],
    ['needs-input', 'live'],
    ['finished', 'stored'],
    ['errored', 'stored'],
    ['needs-input', 'stored']
  ] as const)('keeps a %s report’s words as the worker wrote them, %s', (reason, path) => {
    const dispatch = host.db.getDispatchContextById(host.dispatchId)
    if (!dispatch) {
      throw new Error('the Dispatch must exist')
    }
    // Held while the worker waits for mail, the rest is reported later from its stored copy.
    host.waitingForMail = path === 'stored'
    const sent = observeWorker(
      host.db,
      { kind: 'local', dispatch },
      {
        presence: 'at-rest',
        fence: `${reason}:1`,
        legacyStopKey: `${reason}:1`,
        rest: { from: HANDLE, reason, lastOutput: SAID, awaitsReply: reason === 'needs-input' }
      },
      host.deps()
    )
    expect(sent).toBe(path === 'live')
    expect(readWorkerPresence(host.db, host.dispatchId)?.report ?? '').not.toContain(
      'quietWaitWords'
    )
    host.waitingForMail = false
    reconsiderWorkerRest(host.db, host.dispatchId, host.deps())
    expect(reports()).toHaveLength(1)
    expect(reports()[0]).toContain(DIAGNOSTIC)
  })

  it('redacts the same line in a quiet-wait notice, and keeps its stop report’s copy as written', () => {
    const orca = host.startOrca()
    host.post(orca, leadWorkingRow(TURN_START), { from: 'done', to: 'working' })
    vi.setSystemTime(TURN_END)
    host.post(orca, heldRow(TURN_END, { lastAssistantMessage: SAID }))
    const stored = JSON.parse(readWorkerPresence(host.db, host.dispatchId)?.report ?? '{}')
    expect(stored.lastOutput).toBe(SAID)
    expect(stored.quietWaitWords).toContain('NODE_ENV=[redacted:env-value]')
    host.advanceTo(TURN_END + QUIET_WAIT_NOTICE_AFTER_MS)
    const [notice] = host.quietNotices()
    expect(notice.body).toContain('NODE_ENV=[redacted:env-value]')
    expect(notice.body).not.toContain(DIAGNOSTIC)
  })
})
