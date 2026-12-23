import { expect, it } from 'vitest'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { emptyOrcadActivationRecord } from './orcad-activation-record'
import {
  planOrcadUpdate,
  refuseIncompleteRecount,
  type OrcadUpdateForce
} from './orcad-update-plan'

const kept = {
  liveSessions: 1,
  liveRelays: 1,
  chatSessions: 2,
  updateBlockingChats: 0,
  inProcessSessions: 0,
  daemonProtocolVersion: 63,
  startedSinceActivation: 0
}

function plan(census: OrcadTerminalCensus, force?: OrcadUpdateForce) {
  return planOrcadUpdate({
    record: { ...emptyOrcadActivationRecord(), active: 'v1' },
    candidateVersion: 'v2',
    candidateDaemonProtocol: { protocolVersion: 63, previousProtocolVersions: [] },
    census,
    force
  })
}

it('keeps a shared daemon only on verified chat handback and compatible protocol', () => {
  expect(plan(kept)).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
  expect(plan({ ...kept, updateBlockingChats: undefined })).toMatchObject({
    code: 'orcad_update_chats_running'
  })
  expect(plan({ ...kept, daemonProtocolVersion: null })).toMatchObject({
    code: 'orcad_update_daemon_protocol_unverifiable'
  })
  expect(plan({ ...kept, daemonProtocolVersion: 61 })).toMatchObject({
    code: 'orcad_update_strands_live_terminals'
  })
  expect(plan({ ...kept, liveSessions: 2 })).toMatchObject({
    code: 'orcad_update_terminals_running',
    liveTerminals: 1
  })
})

it('refuses a newly busy direct chat even when the last terminal exited before the recount', () => {
  const direct = { ...kept, liveSessions: 0, liveRelays: 0, updateBlockingChats: 1 }
  expect(plan(direct, 'live-terminals')).toMatchObject({ code: 'orcad_update_chats_running' })
  expect(plan({ ...direct, updateBlockingChats: null })).toMatchObject({
    code: 'orcad_update_chats_uncounted'
  })
  expect(refuseIncompleteRecount(kept, { ...direct, updateBlockingChats: 0 })).toMatchObject({
    action: 'defer'
  })
})
