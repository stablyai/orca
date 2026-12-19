import { expect, it } from 'vitest'
import { TerminalMultiplexLinkEstimate } from './terminal-multiplex-link-estimate'
import type { TerminalMultiplexStream } from './terminal-stream-types'

it('keeps a measured slow link paced when its minimum window adds more delay than the BDP', () => {
  let now = 0
  const estimate = new TerminalMultiplexLinkEstimate(() => now, true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the estimator uses only stream identity as its ledger key.
  const sender = {} as TerminalMultiplexStream
  for (let i = 0; i < 16; i += 1) {
    estimate.noteSent(sender, 4096, {
      backlogged: true,
      paced: false,
      connectionInFlightBytes: 0
    })
    now += 200
    estimate.noteAcknowledged(sender, 4096)
  }
  for (let i = 0; i < 16; i += 1) {
    estimate.noteSent(sender, 4096, {
      backlogged: true,
      paced: true,
      connectionInFlightBytes: i * 4096
    })
  }
  for (let i = 0; i < 16; i += 1) {
    now += 200
    estimate.noteAcknowledged(sender, 4096)
    expect(estimate.steadyWindowBytes()).toBe(65536)
  }
})
