import { describe, expect, it } from 'vitest'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from './terminal-update-admission'

/** A daemon hosting `sessionIds` that answers as the real one does: the named sessions, or all of them. */
function makeDaemon(sessionIds: string[]) {
  const live = new Set(sessionIds)
  const work = { requests: 0, rowsSent: 0 }
  return {
    live,
    work,
    list: async (among?: readonly string[]): Promise<string[]> => {
      const rows = among ? among.filter((id) => live.has(id)) : [...live]
      work.requests += 1
      work.rowsSent += rows.length
      return rows
    }
  }
}

// Guards the #55805 perf-scan finding: under an install's hold each reattachment ran its own full
// daemon inventory (300 reattachments x 300 terminals = 90,000 rows listed and transferred),
// whether they arrived together or one after another.
describe('reattachments while an install holds terminal admission closed', () => {
  const ids = Array.from({ length: 300 }, (_, index) => `session-${index}`)

  it('asks the daemon about one terminal each, for 300 that arrive one after another', async () => {
    const daemon = makeDaemon(ids)
    const admission = new TerminalUpdateAdmission(daemon.list)
    admission.acquireCloseLease()

    for (const id of ids) {
      expect((await admission.admit(id)).attachOnly).toBe(true)
    }

    expect(daemon.work).toEqual({ requests: 300, rowsSent: 300 })
  })

  it('asks the daemon about one terminal each, for 300 that arrive together', async () => {
    const daemon = makeDaemon(ids)
    const admission = new TerminalUpdateAdmission(daemon.list)
    admission.acquireCloseLease()

    const admitted = await Promise.all(ids.map((id) => admission.admit(id)))

    expect(admitted.every((spawn) => spawn.attachOnly)).toBe(true)
    expect(daemon.work).toEqual({ requests: 300, rowsSent: 300 })
  })

  it('refuses a session that has exited and admits one that has since started', async () => {
    const daemon = makeDaemon(['exits'])
    const admission = new TerminalUpdateAdmission(daemon.list)
    admission.acquireCloseLease()
    await expect(admission.admit('exits')).resolves.toMatchObject({ attachOnly: true })

    daemon.live.delete('exits')
    daemon.live.add('starts-late')

    await expect(admission.admit('exits')).rejects.toBeInstanceOf(
      TerminalUpdateAdmissionClosedError
    )
    await expect(admission.admit('starts-late')).resolves.toMatchObject({ attachOnly: true })
  })

  it('does not make the install wait for a reattachment that arrives after it closed admission', async () => {
    let answer: (rows: string[]) => void = () => {}
    const admission = new TerminalUpdateAdmission(
      () => new Promise<string[]>((resolve) => (answer = resolve))
    )
    const earlier = await admission.admit(undefined)
    const releaseLease = admission.acquireCloseLease()
    // The daemon has not answered yet: this reattachment is still being decided.
    const late = admission.admit('session-1')

    earlier.release()
    // Without the fix the late reattachment is counted and the install's wait times out.
    await expect(admission.waitForSpawnsToSettle(20)).resolves.toBe(true)

    answer(['session-1'])
    const admitted = await late
    expect(admitted.attachOnly).toBe(true)
    admitted.release()
    releaseLease()
    // A spawn admitted once the lease is gone is waited for as before.
    const next = await admission.admit(undefined)
    await expect(admission.waitForSpawnsToSettle(20)).resolves.toBe(false)
    next.release()
    await expect(admission.waitForSpawnsToSettle(20)).resolves.toBe(true)
  })
})
