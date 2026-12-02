import { describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import {
  collectOrcadTerminalCensus,
  countLiveOrcadDaemonWork,
  type OrcadDaemonGenerationCensus
} from './orcad-terminal-census'
import { reconcileOutstandingRelaysByProtocol } from '../daemon/orcad-finished-relays'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { formatManagedServerStatus } from '../../../cli/hosts/managed-server-format'
import { terminalCensusLabel } from '../../../renderer/src/components/settings/runtime-environments/managed-servers/managed-server-copy'
import type { OrcadManagedRuntimeStatus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'

function session(createdAt: number): SessionInfo {
  return {
    id: `pty-${createdAt}`,
    pid: 1000,
    isAlive: true,
    createdAt
  } as SessionInfo
}

describe('orcad terminal and relay census', () => {
  it('carries relay counts and newer relay-only protocols while keeping terminal timestamps and display counts terminal-only', async () => {
    const generations: OrcadDaemonGenerationCensus[] = [
      {
        protocolVersion: 67,
        daemonInstance: 'start-67',
        sessions: [session(100), session(250)],
        liveRelays: 1,
        runningRelays: 1
      }
    ]
    const census = await collectOrcadTerminalCensus(
      200,
      async () => generations,
      async () => 0,
      async () =>
        new Map([
          [67, 1],
          [69, 2]
        ])
    )

    expect(census).toEqual({
      liveSessions: 5,
      startedSinceActivation: 1,
      daemonProtocolVersion: null,
      daemonProtocolVersions: [67, 69],
      inProcessSessions: 0,
      liveRelays: 3
    })

    // Terminal-only display surfaces subtract liveRelays.
    const status = {
      environmentId: 'env-1',
      activeVersion: 'v1',
      activeAppVersion: '1.0.0',
      previousVersion: null,
      rollbackAvailable: false,
      terminals: census,
      recovery: null,
      migration: null,
      deferredUpdate: null,
      availableUpdate: null
    } as unknown as OrcadManagedRuntimeStatus
    expect(formatManagedServerStatus(status)).toContain('Live terminals: 2')
    expect(terminalCensusLabel(census)).toBe('Running terminals: 2')

    // Compatible force-update preserves the daemon and names both terminals and chats.
    const compatible = planOrcadUpdate({
      record: { ...emptyOrcadActivationRecord(), active: 'v1' },
      candidateVersion: 'v2',
      census: { ...census, answered: true },
      candidateDaemonProtocol: { protocolVersion: 69, previousProtocolVersions: [67, 68] },
      force: 'live-terminals'
    })
    expect(compatible).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
    if (compatible.action === 'proceed') {
      expect(compatible.notes[0]).toContain('2 live terminals and 3 live chats')
    }

    // Incompatible candidate refuses because the newer relay-only daemon (69) would be stranded.
    const incompatible = planOrcadUpdate({
      record: { ...emptyOrcadActivationRecord(), active: 'v1' },
      candidateVersion: 'v2',
      census: { ...census, answered: true },
      candidateDaemonProtocol: { protocolVersion: 67, previousProtocolVersions: [] },
      force: true
    })
    expect(incompatible).toMatchObject({
      action: 'defer',
      code: 'orcad_update_strands_live_terminals'
    })
  })

  it('keeps missing relay generations busy and marks replaced generations unverifiable', async () => {
    const generations: OrcadDaemonGenerationCensus[] = [
      {
        protocolVersion: 67,
        daemonInstance: 'start-a',
        sessions: [],
        liveRelays: 2,
        runningRelays: 0
      }
    ]

    // Missing generation in relay listing stays busy with its recorded count.
    const missing = await collectOrcadTerminalCensus(
      0,
      async () => generations,
      async () => 0,
      async (gens) => reconcileOutstandingRelaysByProtocol(gens, [])
    )
    expect(missing).toMatchObject({
      liveSessions: 2,
      liveRelays: 2,
      daemonProtocolVersion: 67,
      daemonProtocolVersions: [67]
    })

    // Replaced generation (mismatched daemonInstance) is unverifiable.
    const replaced = await collectOrcadTerminalCensus(
      0,
      async () => generations,
      async () => 0,
      async (gens) =>
        reconcileOutstandingRelaysByProtocol(gens, [
          {
            close: async () => ({ closed: true }),
            relays: [],
            protocolVersion: 67,
            daemonInstance: 'start-b',
            sameStart: true,
            reportsOutputEnded: true,
            newer: false
          }
        ])
    )
    expect(replaced.liveSessions).toBeNull()
  })

  it('uses the fast count path for steady checks and re-lists freshly on reconnect with identical counts', async () => {
    const countOutstanding = vi.fn(async () => 0)

    // Live terminal or running relay skips relay listing.
    expect(
      await countLiveOrcadDaemonWork(
        async () => [{ protocolVersion: 67, sessions: [session(1)], liveRelays: 0 }],
        countOutstanding,
        () => false
      )
    ).toBe(1)
    expect(
      await countLiveOrcadDaemonWork(
        async () => [{ protocolVersion: 67, sessions: [], liveRelays: 2, runningRelays: 1 }],
        countOutstanding,
        () => false
      )
    ).toBe(2)
    // Pre-runningRelays daemon stays conservative without listing.
    expect(
      await countLiveOrcadDaemonWork(
        async () => [{ protocolVersion: 67, sessions: [], liveRelays: 1 }],
        countOutstanding,
        () => false
      )
    ).toBe(1)
    expect(countOutstanding).not.toHaveBeenCalled()

    // Ended-only records with identical counts across two checks always consult a fresh listing
    // (a reconnect or another client may have changed relay state with identical protocol:count).
    const endedGen: OrcadDaemonGenerationCensus[] = [
      {
        protocolVersion: 67,
        daemonInstance: 'start-1',
        sessions: [],
        liveRelays: 1,
        runningRelays: 0
      }
    ]
    countOutstanding.mockResolvedValueOnce(0).mockResolvedValueOnce(1)
    expect(
      await countLiveOrcadDaemonWork(
        async () => endedGen,
        countOutstanding,
        () => false
      )
    ).toBe(0)
    expect(
      await countLiveOrcadDaemonWork(
        async () => endedGen,
        countOutstanding,
        () => false
      )
    ).toBe(1)
    expect(countOutstanding).toHaveBeenCalledTimes(2)

    // Reachable newer relay-only daemon is checked even when current daemon has 0 relays.
    countOutstanding.mockResolvedValueOnce(1)
    expect(
      await countLiveOrcadDaemonWork(
        async () => [{ protocolVersion: 67, sessions: [], liveRelays: 0, runningRelays: 0 }],
        countOutstanding,
        () => true
      )
    ).toBe(1)
  })
})
