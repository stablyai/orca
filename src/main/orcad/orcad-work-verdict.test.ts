import { describe, expect, it } from 'vitest'
import { installOrcadWorkProbes, readOrcadWorkVerdict } from './orcad-work-verdict'

function install(states: { state: string }[]): void {
  installOrcadWorkProbes({
    agentStates: () => states,
    automationsBusy: () => false,
    emulatorsBusy: async () => false
  })
}

// The control plane sleeps a closed-laptop VM sooner on `awaitingHuman`; a wrong true costs a user's work.
describe('orcad work verdict: awaiting a person', () => {
  it('says so only when idle and an agent has ended its turn', async () => {
    install([{ state: 'done' }])
    expect(await readOrcadWorkVerdict(null, 1)).toMatchObject({
      verdict: 'idle',
      awaitingHuman: true
    })
    install([{ state: 'waiting' }, { state: 'blocked' }])
    expect((await readOrcadWorkVerdict(null, 1)).awaitingHuman).toBe(true)
    install([])
    expect((await readOrcadWorkVerdict(null, 1)).awaitingHuman).toBe(false)
    install([{ state: 'done' }, { state: 'working' }])
    const busy = await readOrcadWorkVerdict(null, 1)
    expect(busy.verdict).toBe('busy')
    expect(busy.awaitingHuman).toBeUndefined()
  })
})
