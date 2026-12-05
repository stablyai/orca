import { describe, expect, it } from 'vitest'
import { ORCAD_UPDATE_TERMINALS_RUNNING_CODE } from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  type WslHostDeferredUpdate
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  wslHostDeferredUpdateAction,
  wslHostDeferredUpdateRequest
} from './wsl-host-deferred-update-action'

const deferred = (
  code: string,
  extra: Partial<WslHostDeferredUpdate> = {}
): WslHostDeferredUpdate => ({
  candidateVersion: '2.0.0',
  code,
  reason: 'deferred',
  forceable: true,
  incumbentVersion: '1.0.0',
  countedNoChats: true,
  ...extra
})

describe('wslHostDeferredUpdateRequest', () => {
  it('passes running terminals with an Update pinned to the deferred build, never Force', () => {
    const live = deferred(ORCAD_UPDATE_TERMINALS_RUNNING_CODE)
    expect(wslHostDeferredUpdateAction(live)).toBe('update-keeping-terminals')
    expect(wslHostDeferredUpdateRequest(live)).toEqual({
      intent: 'update',
      pastLiveTerminals: { incumbentVersion: '1.0.0' }
    })
  })

  it('keeps plain Update for deferrals passing terminals could not cover', () => {
    for (const other of [
      deferred('orcad_update_chats_running'),
      deferred('orcad_update_ends_in_process_terminals'),
      deferred('orcad_update_terminal_census_unavailable'),
      deferred(ORCAD_UPDATE_TERMINALS_RUNNING_CODE, { forceable: false }),
      // An older main names no incumbent to pin to.
      deferred(ORCAD_UPDATE_TERMINALS_RUNNING_CODE, { incumbentVersion: undefined }),
      // The server never counted its chats, so passing terminals would only defer again.
      deferred(ORCAD_UPDATE_TERMINALS_RUNNING_CODE, { countedNoChats: undefined })
    ]) {
      expect(wslHostDeferredUpdateRequest(other)).toEqual({ intent: 'update' })
    }
  })

  it('offers no Update for a newer Orca host or no deferral', () => {
    expect(wslHostDeferredUpdateRequest(deferred(ORCAD_HOST_NEWER_DEFERRAL_CODE))).toBeNull()
    expect(wslHostDeferredUpdateRequest(null)).toBeNull()
  })
})
