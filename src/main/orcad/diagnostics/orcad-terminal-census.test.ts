import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import {
  discoverNewerProtocolHolds,
  heldNewerDaemonGenerations,
  pruneDeadNewerProtocolHolds
} from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { getDaemonPidPath } from '../../daemon/launch/daemon-spawner'
import {
  collectOrcadTerminalCensus,
  countLiveOrcadDaemonWork,
  type OrcadDaemonGenerationCensus
} from './orcad-terminal-census'
import {
  listRelaysByStart,
  reconcileOutstandingRelaysByProtocol,
  type RelayListClient
} from '../daemon/orcad-finished-relays'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { formatManagedServerStatus } from '../../../cli/hosts/managed-server-format'
import type { OrcadManagedRuntimeStatus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'

function session(createdAt: number): SessionInfo {
  return {
    sessionId: `pty-${createdAt}`,
    state: 'running',
    shellState: 'ready',
    pid: 1000,
    isAlive: true,
    createdAt,
    cols: 80,
    rows: 24,
    cwd: '/tmp'
  }
}

describe('orcad terminal and relay census', () => {
  it('carries relay counts and newer relay-only protocols while keeping terminal timestamps and display counts terminal-only', async () => {
    const generations: OrcadDaemonGenerationCensus[] = [
      {
        protocolVersion: 67,
        daemonInstance: 'start-67',
        providerRelay: true,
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
    const status: OrcadManagedRuntimeStatus = {
      environmentId: 'env-1',
      sshTargetId: 'ssh-1',
      activeVersion: 'v1',
      activeAppVersion: '1.0.0',
      previousVersion: null,
      activatedAt: null,
      rollbackAvailable: false,
      terminals: census,
      recovery: null,
      migration: null,
      deferredUpdate: null,
      availableUpdate: null
    }
    expect(formatManagedServerStatus(status)).toContain('Live terminals: 2')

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

  it('keeps missing relay generations busy, marks replaced generations unverifiable, and handles separate PTY + relay daemons sharing a protocol', async () => {
    const generations: OrcadDaemonGenerationCensus[] = [
      {
        protocolVersion: 67,
        daemonInstance: 'start-a',
        providerRelay: true,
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

    // Replaced generation (mismatched daemonInstance on a relay-hosting daemon) is unverifiable.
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

    // Separate PTY-only Rust daemon (providerRelay: false, liveRelays: 0) + lazy Node relay daemon
    // sharing protocol 67 must NOT suppress listing or be misclassified as replaced.
    const rustPtyOnly: OrcadDaemonGenerationCensus[] = [
      {
        protocolVersion: 67,
        daemonInstance: 'rust-1',
        providerRelay: false,
        sessions: [],
        liveRelays: 0,
        runningRelays: 0
      }
    ]
    const lazyRelayClient: RelayListClient = {
      protocolVersion: 67,
      isConnected: () => true,
      getDaemonIdentity: () => ({
        pid: 2,
        protocolVersion: 67,
        launchNonce: 'node-relay-2',
        startedAtMs: 1_000,
        providerRelay: true
      }),
      ensureConnectedWithin: async () => {},
      list: async () => ({
        daemonInstance: 'node-relay-2',
        reportsOutputEnded: true,
        relays: [
          {
            relayId: 'r-live',
            chatKey: 'chat-1',
            agent: 'codex',
            pid: 99,
            spawnedAtMs: 100,
            attached: false,
            exit: null,
            nextSeq: 1,
            ackedSeq: 0,
            pendingCount: 0
          }
        ]
      }),
      close: async () => ({ closed: true }),
      newer: false
    }
    const splitDaemonStarts = await listRelaysByStart({
      getClients: async () => [lazyRelayClient]
    })
    const splitCensus = await collectOrcadTerminalCensus(
      0,
      async () => rustPtyOnly,
      async () => 0,
      async (gens) => reconcileOutstandingRelaysByProtocol(gens, splitDaemonStarts)
    )
    expect(splitCensus).toMatchObject({
      liveSessions: 1,
      liveRelays: 1,
      daemonProtocolVersion: 67,
      daemonProtocolVersions: [67]
    })
  })

  it('uses the fast count path for steady checks, avoids cold-connecting untouched newer daemons, and re-lists ended records freshly', async () => {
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
    // Held newer daemon returns null without recurring idle listings.
    expect(
      await countLiveOrcadDaemonWork(
        async () => [{ protocolVersion: 67, sessions: [], liveRelays: 0, runningRelays: 0 }],
        countOutstanding,
        () => true
      )
    ).toBeNull()
    expect(countOutstanding).not.toHaveBeenCalled()

    // Ended-only records with identical counts across two checks always consult a fresh listing.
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

    // PTY-only Rust daemon checks the separate relay daemon instead of short-circuiting to 0.
    countOutstanding.mockResolvedValueOnce(1)
    expect(
      await countLiveOrcadDaemonWork(
        async () => [
          {
            protocolVersion: 67,
            providerRelay: false,
            sessions: [],
            liveRelays: 0,
            runningRelays: 0
          }
        ],
        countOutstanding,
        () => false
      )
    ).toBe(1)
  })

  it('prunes dead held-newer daemons while keeping live-PID or unverifiable holds without recurring socket probes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-pr9-newer-hold-'))
    const newerVersion = PROTOCOL_VERSION + 2
    try {
      const { createServer } = await import('node:net')
      const { getDaemonSocketPath } = await import('../../daemon/launch/daemon-spawner')
      const pidIdentity = await import('../../daemon/endpoint/identity/daemon-pid-identity')
      const identitySpy = vi
        .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
        .mockResolvedValue('match')
      const socketPath = getDaemonSocketPath(dir, newerVersion)
      const server = createServer()
      await new Promise<void>((resolve) => server.listen(socketPath, resolve))
      try {
        // Record a live PID (this test process) in the pid file so discovery holds newerVersion with a known PID.
        await writeFile(
          getDaemonPidPath(dir, newerVersion),
          JSON.stringify({ pid: process.pid, launchNonce: 'newer-1', startedAtMs: 1 }),
          'utf8'
        )
        await discoverNewerProtocolHolds(dir)
        expect(heldNewerDaemonGenerations().protocols).toEqual([newerVersion])
        identitySpy.mockRestore()

        const emptyGen: OrcadDaemonGenerationCensus[] = [
          {
            protocolVersion: PROTOCOL_VERSION,
            providerRelay: true,
            sessions: [],
            liveRelays: 0,
            runningRelays: 0,
            outstandingRelays: 0
          }
        ]
        const countOutstanding = vi.fn(async () => 0)

        // While the held PID is alive, even if the socket closes/disappears, idle census stays
        // conservative (null) and keeps the hold without releasing it.
        await new Promise<void>((resolve) => server.close(() => resolve()))
        expect(
          await countLiveOrcadDaemonWork(
            async () => emptyGen,
            countOutstanding,
            () => pruneDeadNewerProtocolHolds()
          )
        ).toBeNull()
        expect(heldNewerDaemonGenerations().protocols).toEqual([newerVersion])

        // An unverifiable classifier verdict also fails closed and keeps the hold.
        expect(
          await countLiveOrcadDaemonWork(
            async () => emptyGen,
            countOutstanding,
            () => pruneDeadNewerProtocolHolds(async () => 'unverifiable')
          )
        ).toBeNull()
        expect(heldNewerDaemonGenerations().protocols).toEqual([newerVersion])
      } finally {
        if (server.listening) {
          await new Promise<void>((resolve) => server.close(() => resolve()))
        }
      }

      // Once the held newer daemon is proven exited, idle census clears the stale hold and returns 0.
      const countOutstanding = vi.fn(async () => 0)
      expect(
        await countLiveOrcadDaemonWork(
          async () => [
            {
              protocolVersion: PROTOCOL_VERSION,
              providerRelay: true,
              sessions: [],
              liveRelays: 0,
              runningRelays: 0,
              outstandingRelays: 0
            }
          ],
          countOutstanding,
          () => pruneDeadNewerProtocolHolds(async () => 'exited')
        )
      ).toBe(0)
      expect(heldNewerDaemonGenerations().protocols).toEqual([])
      expect(countOutstanding).not.toHaveBeenCalled()
    } finally {
      await discoverNewerProtocolHolds(join(dir, 'empty-reset'))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reconciles coexisting primary and adopted lazy relay daemons on the same protocol without false null', async () => {
    const { reconcileOutstandingRelaysByProtocol } = await import('../daemon/orcad-finished-relays')
    const result = reconcileOutstandingRelaysByProtocol(
      [
        {
          protocolVersion: 67,
          daemonInstance: 'primary-1',
          providerRelay: true,
          liveRelays: 1
        }
      ],
      [
        {
          close: async () => ({ closed: true }),
          relays: [],
          protocolVersion: 67,
          daemonInstance: 'primary-1',
          sameStart: true,
          reportsOutputEnded: true,
          newer: false
        },
        {
          close: async () => ({ closed: true }),
          relays: [],
          protocolVersion: 67,
          daemonInstance: 'lazy-2',
          sameStart: true,
          reportsOutputEnded: true,
          newer: false
        }
      ]
    )
    expect(result).not.toBeNull()
    expect(result?.size).toBe(0)
  })
})
