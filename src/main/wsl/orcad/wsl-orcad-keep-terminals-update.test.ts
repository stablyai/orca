import { describe, expect, it } from 'vitest'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { ORCAD_UPDATE_TERMINALS_RUNNING_CODE } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { CURRENT_ORCAD_DAEMON_PROTOCOL } from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { wslHostConnectOptions } from '../host-lifecycle/wsl-host-connect-request'
import { wslOrcadDeployForce } from './wsl-orcad-update-admission'

const record = { ...emptyOrcadActivationRecord(), active: 'v1' }

function liveCensus(chatSessions: number | undefined): OrcadTerminalCensus {
  return {
    liveSessions: 3,
    startedSinceActivation: 0,
    daemonProtocolVersion: CURRENT_ORCAD_DAEMON_PROTOCOL.protocolVersion,
    inProcessSessions: 0,
    ...(chatSessions === undefined ? {} : { chatSessions })
  }
}

function plan(census: OrcadTerminalCensus, force: ReturnType<typeof wslOrcadDeployForce>) {
  return planOrcadUpdate({
    record,
    candidateVersion: 'v2',
    census,
    candidateDaemonProtocol: CURRENT_ORCAD_DAEMON_PROTOCOL,
    ...(force === undefined ? {} : { force })
  })
}

// "Update now (terminals keep running)" is an Update that passes counted live terminals.
const request = wslHostConnectOptions({
  intent: 'update',
  pastLiveTerminals: { incumbentVersion: 'v1' }
})
const keepTerminals = wslOrcadDeployForce(
  request.intent === 'update' ? 'update' : 'connect',
  request.pastLiveTerminals
)

describe('Update now (terminals keep running) on a WSL host', () => {
  it('passes counted live terminals, which survive on their daemon', () => {
    expect(keepTerminals).toBe('live-terminals')
    expect(plan(liveCensus(0), keepTerminals)).toMatchObject({ action: 'proceed' })
  })

  it('holds while chats run, since the restart would end their turns', () => {
    expect(plan(liveCensus(2), keepTerminals)).toMatchObject({
      action: 'defer',
      code: 'orcad_update_chats_running'
    })
    // So the row offers no keep-terminals button while chats run either.
    expect(plan(liveCensus(2), undefined)).toMatchObject({ code: 'orcad_update_chats_running' })
    expect(plan(liveCensus(0), undefined)).toMatchObject({
      code: ORCAD_UPDATE_TERMINALS_RUNNING_CODE
    })
  })

  it('holds when the server never counted its chats, unless full force accepts ending them', () => {
    // Servers from before chat counts omit the field; a count that failed reports null.
    for (const unknown of [liveCensus(undefined), { ...liveCensus(0), chatSessions: null }]) {
      expect(plan(unknown, keepTerminals)).toMatchObject({
        action: 'defer',
        code: 'orcad_update_chats_uncounted'
      })
      expect(plan(unknown, true)).toMatchObject({ action: 'proceed' })
    }
    // Plain Update reports the same hold, so no row offers passing terminals that loops back here.
    expect(plan(liveCensus(undefined), undefined)).toMatchObject({
      action: 'defer',
      code: 'orcad_update_chats_uncounted'
    })
  })

  // The row's Update anyway over a stopped server sends no uncounted flag (#52171 follow-up).
  it('passes a still-stopped server, but keeps every hold on one alive again at confirm', () => {
    const force = wslOrcadDeployForce(
      'update',
      wslHostConnectOptions({ pastLiveTerminals: { incumbentVersion: 'v1' } }).pastLiveTerminals
    )
    const stopped: OrcadTerminalCensus = {
      liveSessions: null,
      startedSinceActivation: null,
      daemonProtocolVersion: null,
      inProcessSessions: 0,
      incumbentStopped: true
    }
    const attachable = [CURRENT_ORCAD_DAEMON_PROTOCOL.protocolVersion]
    expect(
      planOrcadUpdate({
        record,
        candidateVersion: 'v2',
        census: stopped,
        candidateDaemonProtocol: CURRENT_ORCAD_DAEMON_PROTOCOL,
        hostDaemonProtocols: attachable,
        ...(force === undefined ? {} : { force })
      })
    ).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
    // Alive again: its in-process terminals and running chats still hold the update.
    expect(plan({ ...liveCensus(0), inProcessSessions: 2 }, force)).toMatchObject({
      action: 'defer',
      code: 'orcad_update_ends_in_process_terminals'
    })
    expect(plan(liveCensus(2), force)).toMatchObject({ action: 'defer' })
  })
})
