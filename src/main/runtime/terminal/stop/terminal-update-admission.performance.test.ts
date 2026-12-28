import { describe, expect, it } from 'vitest'
import { TerminalUpdateAdmission } from './terminal-update-admission'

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

  it('asks the daemon about one terminal each, for 300 that arrive together', async () => {
    const daemon = makeDaemon(ids)
    const admission = new TerminalUpdateAdmission(daemon.list)
    admission.acquireCloseLease()

    const admitted = await Promise.all(ids.map((id) => admission.admit(id)))

    expect(admitted.every((spawn) => spawn.attachOnly)).toBe(true)
    expect(daemon.work).toEqual({ requests: 300, rowsSent: 300 })
  })
})
