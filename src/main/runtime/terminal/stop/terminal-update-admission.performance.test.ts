import { describe, expect, it } from 'vitest'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from './terminal-update-admission'

/** A daemon whose inventory answers only when the test lets it, with the sessions alive when asked. */
function makeDaemon(sessionIds: string[]) {
  const live = new Set(sessionIds)
  const unanswered: (() => void)[] = []
  return {
    live,
    unanswered,
    list: (): Promise<string[]> => {
      const aliveWhenAsked = [...live]
      return new Promise((resolve) => unanswered.push(() => resolve(aliveWhenAsked)))
    }
  }
}
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

// Guards the #55805 perf-scan finding: under an install's hold each reattachment ran its own full
// daemon inventory (300 reattachments x 300 terminals = 90,000 rows listed and transferred).
describe('reattachments while an install holds terminal admission closed', () => {
  it('asks the daemon twice for 300 reattachments that arrive together', async () => {
    const ids = Array.from({ length: 300 }, (_, index) => `session-${index}`)
    const daemon = makeDaemon(ids)
    const admission = new TerminalUpdateAdmission(daemon.list)
    admission.acquireCloseLease()

    const admitted = Promise.all(ids.map((id) => admission.admit(id)))
    await settle()
    expect(daemon.unanswered).toHaveLength(1)
    daemon.unanswered[0]()
    await settle()
    expect(daemon.unanswered).toHaveLength(2)
    daemon.unanswered[1]()

    expect((await admitted).every((spawn) => spawn.attachOnly)).toBe(true)
    await settle()
    expect(daemon.unanswered).toHaveLength(2)
  })

  it('never admits a session that exited before its reattachment arrived, whatever an older inventory says', async () => {
    const daemon = makeDaemon(['exits', 'starts-late'])
    daemon.live.delete('starts-late')
    const admission = new TerminalUpdateAdmission(daemon.list)
    admission.acquireCloseLease()

    const early = admission.admit('exits')
    await settle()
    daemon.live.delete('exits')
    daemon.live.add('starts-late')
    const afterExit = admission.admit('exits')
    const afterStart = admission.admit('starts-late')
    await settle()
    daemon.unanswered[0]()
    await settle()
    daemon.unanswered[1]()

    await expect(early).resolves.toMatchObject({ attachOnly: true })
    await expect(afterExit).rejects.toBeInstanceOf(TerminalUpdateAdmissionClosedError)
    await expect(afterStart).resolves.toMatchObject({ attachOnly: true })
  })
})
