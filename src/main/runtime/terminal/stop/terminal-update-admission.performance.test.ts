import { describe, expect, it } from 'vitest'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from './terminal-update-admission'

// Guards #55805's perf-scan finding: every reattachment under an install's hold ran a full daemon inventory.
describe('reattachment cost while an install holds admission closed', () => {
  it('asks the daemon once for 300 reattachments, and again only under a new hold', async () => {
    let inventories = 0
    const admission = new TerminalUpdateAdmission(async () => {
      inventories += 1
      return ['live-session']
    })
    const release = admission.acquireCloseLease()

    const admitted = await Promise.all(
      Array.from({ length: 300 }, () => admission.admit('live-session'))
    )
    expect(admitted.every((spawn) => spawn.attachOnly)).toBe(true)
    await expect(admission.admit('exited-session')).rejects.toThrow(
      TerminalUpdateAdmissionClosedError
    )
    expect(inventories).toBe(1)

    admitted.forEach((spawn) => spawn.release())
    release()
    const releaseAgain = admission.acquireCloseLease()
    await admission.admit('live-session').then((spawn) => spawn.release())
    expect(inventories).toBe(2)
    releaseAgain()
  })

  it('asks again after a daemon that did not answer', async () => {
    const answers: (string[] | null)[] = [null, ['live-session']]
    const admission = new TerminalUpdateAdmission(async () => answers.shift() ?? null)
    const release = admission.acquireCloseLease()

    await expect(admission.admit('live-session')).rejects.toThrow(
      TerminalUpdateAdmissionClosedError
    )
    await expect(admission.admit('live-session')).resolves.toMatchObject({ attachOnly: true })
    release()
  })
})
