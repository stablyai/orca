import { describe, expect, it } from 'vitest'
import type { WslHostDeferredUpdate } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslHostDeferredUpdateAction } from './wsl-host-deferred-update-action'

const deferred = (code: string, forceable = true): WslHostDeferredUpdate => ({
  candidateVersion: '2.0.0',
  code,
  reason: 'deferred',
  forceable
})

describe('wslHostDeferredUpdateAction', () => {
  it('offers the forced update when only running terminals hold it back, as they survive it', () => {
    expect(wslHostDeferredUpdateAction(deferred('orcad_update_terminals_running'))).toBe(
      'update-keeping-terminals'
    )
  })

  it('keeps plain Update for deferrals a forced update could end or strand terminals over', () => {
    expect(wslHostDeferredUpdateAction(deferred('orcad_update_ends_in_process_terminals'))).toBe(
      'update'
    )
    expect(wslHostDeferredUpdateAction(deferred('orcad_update_terminal_census_unavailable'))).toBe(
      'update'
    )
    expect(wslHostDeferredUpdateAction(deferred('orcad_update_terminals_running', false))).toBe(
      'update'
    )
  })

  it('offers no Update for a newer Orca host or no deferral', () => {
    expect(wslHostDeferredUpdateAction(deferred('orcad_host_newer'))).toBeNull()
    expect(wslHostDeferredUpdateAction(null)).toBeNull()
  })
})
