import { describe, expect, it } from 'vitest'
import { paneRecoveryCause } from './remote-runtime-recovery-copy'

describe('paneRecoveryCause', () => {
  it('names a terminal the host has no process for, even though its retry is parked', () => {
    expect(paneRecoveryCause({ waiting: true, waitReason: 'no-pty' })).toBe('terminal-not-found')
  })
})
