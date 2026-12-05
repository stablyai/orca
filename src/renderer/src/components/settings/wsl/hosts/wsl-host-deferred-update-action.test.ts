import { describe, expect, it } from 'vitest'
import { ORCAD_UPDATE_TERMINALS_RUNNING_CODE } from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_HOST_NEWER_DEFERRAL_CODE,
  type WslHostDeferredUpdate
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  wslHostDeferredUpdateAction,
  wslHostDeferredUpdateRequest,
  wslHostUpdateAnywayRequest
} from './wsl-host-deferred-update-action'
import {
  wslHostDeferredUpdateLine,
  wslHostUpdateAnywayMessage
} from './wsl-host-deferred-update-copy'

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

// A server that stopped and couldn't restart: plain Update defers again, so the row confirms an Update anyway (#52171).
describe('a deferral over a stopped server', () => {
  const stopped = deferred('orcad_update_terminal_census_unavailable', { incumbentStopped: true })

  it('opens the Update anyway confirm instead of a plain Update', () => {
    expect(wslHostDeferredUpdateAction(stopped)).toBe('repair-stopped-server')
    expect(wslHostDeferredUpdateRequest(stopped)).toBeNull()
    expect(wslHostUpdateAnywayRequest(stopped)).toEqual({
      intent: 'update',
      // Never uncounted: a server alive again at confirm keeps its chat and in-process holds.
      pastLiveTerminals: { incumbentVersion: '1.0.0' }
    })
    expect(
      wslHostUpdateAnywayRequest(deferred('orcad_update_terminal_census_unavailable'))
        .pastLiveTerminals
    ).toEqual({ incumbentVersion: '1.0.0', uncounted: true })
  })

  it('needs a forceable deferral pinned to its incumbent', () => {
    expect(wslHostDeferredUpdateAction({ ...stopped, forceable: false })).toBe('update')
    expect(wslHostDeferredUpdateAction({ ...stopped, incumbentVersion: undefined })).toBe('update')
  })

  it('says the server stopped, not that the host is unreachable', () => {
    const line = wslHostDeferredUpdateLine(stopped)
    expect(line).toContain('stopped and couldn’t restart')
    expect(line).not.toContain('reachable')
    expect(wslHostUpdateAnywayMessage(stopped)).toContain('keep running')
  })

  it('tells a stopped server with unattachable terminals to close them first', () => {
    const strands = deferred('orcad_update_strands_live_terminals', {
      incumbentStopped: true,
      forceable: false
    })
    const line = wslHostDeferredUpdateLine(strands)
    expect(line).toContain('Close them, then update')
    expect(line).not.toContain('open terminals keep running')
    expect(wslHostDeferredUpdateLine({ ...stopped, forceable: false })).not.toContain(
      'open terminals keep running'
    )
  })
})
