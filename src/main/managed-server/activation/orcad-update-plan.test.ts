import { expect, it } from 'vitest'
import {
  orcadUpdateConsent,
  readOrcadUpdateConsent
} from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { managedOrcadUpdateForce } from '../lifecycle/updates/orcad-managed-update-decision'
import type { OrcadTerminalCensus } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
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

it('requires separate consent for a legacy handoff and still protects a late direct chat', () => {
  const legacy = { ...kept, legacyChatHandoff: true as const }
  expect(plan(legacy)).toMatchObject({ code: 'orcad_update_legacy_chats' })
  expect(plan({ ...legacy, liveSessions: 2 }, 'live-terminals')).toMatchObject({
    code: 'orcad_update_legacy_chats'
  })
  expect(plan(legacy, true)).toMatchObject({ code: 'orcad_update_legacy_chats' })
  const consent = orcadUpdateConsent('v1', 'legacy-chats')
  const pastLiveTerminals = readOrcadUpdateConsent(JSON.parse(JSON.stringify(consent)))
  expect(pastLiveTerminals).toEqual({ incumbentVersion: 'v1', legacyChatHandoff: true })
  const force = managedOrcadUpdateForce({ pastLiveTerminals })
  expect(plan(legacy, force)).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
  expect(plan({ ...legacy, updateBlockingChats: 1 }, force)).toMatchObject({
    code: 'orcad_update_chats_running'
  })
  expect(plan({ ...legacy, updateBlockingChats: null }, force)).toMatchObject({
    code: 'orcad_update_chats_uncounted'
  })
  expect(plan({ ...legacy, daemonProtocolVersion: 61 }, force)).toMatchObject({
    code: 'orcad_update_strands_live_terminals'
  })
})

it('unblocks answered uncounted censuses under full force after verifying live daemons', () => {
  const uncounted: OrcadTerminalCensus = {
    liveSessions: null,
    liveRelays: null,
    startedSinceActivation: null,
    daemonProtocolVersion: null,
    inProcessSessions: 0,
    chatSessions: 0,
    answered: true
  }
  const planUncounted = (
    census: OrcadTerminalCensus,
    force?: OrcadUpdateForce,
    hostDaemonProtocols?: readonly number[]
  ) =>
    planOrcadUpdate({
      record: { ...emptyOrcadActivationRecord(), active: '1.4.292' },
      candidateVersion: '1.4.331',
      candidateDaemonProtocol: { protocolVersion: 82, previousProtocolVersions: [69] },
      census,
      ...(hostDaemonProtocols === undefined ? {} : { hostDaemonProtocols }),
      ...(force === undefined ? {} : { force })
    })

  // Plain update and bare --force ('live-terminals') defer with forceable: true (need --yes).
  expect(
    planUncounted({
      ...uncounted,
      unverifiableCause: { stage: 'generation_inventory_failed', protocolVersion: 68 }
    })
  ).toMatchObject({
    action: 'defer',
    code: 'orcad_update_terminal_census_unavailable',
    forceable: true,
    reason: expect.stringContaining('generation_inventory_failed, daemon v68')
  })
  expect(planUncounted(uncounted, 'live-terminals')).toMatchObject({
    action: 'defer',
    code: 'orcad_update_terminal_census_unavailable',
    forceable: true
  })

  // Full force checks hostDaemonProtocols: attachable keeps daemons; empty replaces; bad defers.
  expect(planUncounted(uncounted, true, [69])).toMatchObject({
    action: 'proceed',
    preservesLiveDaemon: true
  })
  expect(planUncounted(uncounted, true, [])).toMatchObject({
    action: 'proceed',
    preservesLiveDaemon: false
  })
  expect(planUncounted(uncounted, true, [99])).toMatchObject({
    action: 'defer',
    code: 'orcad_update_strands_live_terminals'
  })
  const unprobed = planUncounted(uncounted, true)
  expect(unprobed).toMatchObject({
    action: 'defer',
    code: 'orcad_update_daemon_protocol_unverifiable'
  })
  expect('forceable' in unprobed ? unprobed.forceable : undefined).toBeUndefined()

  // Unanswered censuses and legacyChatHandoff guards never proceed even under full force.
  const unanswered = { ...uncounted, answered: undefined }
  expect(planUncounted(unanswered, true, [69])).toMatchObject({
    action: 'defer',
    code: 'orcad_update_daemon_protocol_unverifiable'
  })
  expect(planUncounted({ ...unanswered, daemonProtocolVersion: 69 }, true)).toMatchObject({
    action: 'defer',
    code: 'orcad_update_daemon_protocol_unverifiable'
  })
  expect(
    planUncounted({ ...uncounted, daemonProtocolVersion: 69, legacyChatHandoff: true }, true, [69])
  ).toMatchObject({
    action: 'defer',
    code: 'orcad_update_daemon_protocol_unverifiable'
  })
})
