import { describe, expect, it, vi } from 'vitest'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { CURRENT_ORCAD_DAEMON_PROTOCOL } from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { readWslOrcadIncumbent, type WslOrcadIncumbentDependencies } from './wsl-orcad-incumbent'

const record = {
  ...emptyOrcadActivationRecord(),
  active: '0.1.0+old',
  activatedAt: '2026-11-01T00:00:00.000Z'
}

// The wake outcomes that leave the incumbent stopped and uncounted.
type Wake =
  | { outcome: 'unverifiable' }
  | { outcome: 'fenced' }
  | { outcome: 'recovery-refused'; reason: string; launchBlocked: OrcadLaunchBlockedError }

async function incumbentAfterWake(wake: Wake) {
  const census = vi.fn<WslOrcadIncumbentDependencies['census']>()
  const dependencies: WslOrcadIncumbentDependencies = {
    wake: async () => wake,
    probe: vi.fn(),
    readBuildHash: vi.fn(),
    listen: vi.fn(),
    census,
    provenStopped: vi.fn()
  }
  const incumbent = await readWslOrcadIncumbent(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused wake returns before any other context or slot field is read.
    { context: { activationRecord: record } as never, slot: {} as never },
    dependencies
  )
  expect(census).not.toHaveBeenCalled()
  return incumbent
}

// An incumbent Orca never started has no daemon to ask; blaming the daemon hid the real check (#51014).
describe('readWslOrcadIncumbent when the incumbent cannot be woken', () => {
  it.each([false, 'live-terminals', true] as const)(
    'names the inconclusive liveness check, not a silent daemon (force %s)',
    async (force) => {
      const incumbent = await incumbentAfterWake({ outcome: 'unverifiable' })
      expect(incumbent.readiness).toBeNull()
      expect(incumbent.census.liveSessions).toBeNull()
      const plan = planOrcadUpdate({
        record,
        candidateVersion: '0.1.0+new',
        census: incumbent.census,
        candidateDaemonProtocol: CURRENT_ORCAD_DAEMON_PROTOCOL,
        force
      })
      expect(plan).toMatchObject({
        action: 'defer',
        code:
          force === true
            ? 'orcad_update_daemon_protocol_unverifiable'
            : 'orcad_update_terminal_census_unavailable'
      })
      expect(plan).not.toHaveProperty('forceable')
      const reason = 'reason' in plan ? plan.reason : ''
      expect(reason).toContain('could not tell whether orcad 0.1.0+old is still running')
      expect(reason).not.toMatch(/terminal daemon did not (answer|report)/)
      expect((await incumbent.recount()).unansweredBecause).toBe(incumbent.census.unansweredBecause)
    }
  )

  it('names a held activation lock', async () => {
    const incumbent = await incumbentAfterWake({ outcome: 'fenced' })
    expect(incumbent.census.unansweredBecause).toContain('activation lock')
  })

  it('carries a recovery the slot guard refused', async () => {
    const s2 = new OrcadLaunchBlockedError('S2', false, { context: 'recovery' })
    const wake = { outcome: 'recovery-refused', reason: s2.message, launchBlocked: s2 } as const
    const incumbent = await incumbentAfterWake(wake)
    expect(incumbent.launchBlocked).toBe(s2)
  })
})

// An app update can end the incumbent for good; a wake that fails then must not defer forever (#52171).
describe('readWslOrcadIncumbent when waking the incumbent fails', () => {
  async function failedWake(
    provenStopped: WslOrcadIncumbentDependencies['provenStopped'],
    failure = new Error('The orcad never published an orca_server_ready line.')
  ) {
    const census = vi.fn<WslOrcadIncumbentDependencies['census']>()
    const incumbent = await readWslOrcadIncumbent(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed wake reads only the record and the slot paths.
        context: {
          activationRecord: record,
          remoteHome: '/home/u',
          host: getRemoteHostPlatform('linux-x64')
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed stop proof never reads the slot.
        slot: {} as never
      },
      {
        wake: async () => {
          throw failure
        },
        probe: vi.fn(),
        readBuildHash: vi.fn(),
        listen: vi.fn(),
        census,
        provenStopped
      }
    )
    expect(census).not.toHaveBeenCalled()
    return incumbent
  }

  const plan = (census: Parameters<typeof planOrcadUpdate>[0]['census'], daemons?: number[]) =>
    planOrcadUpdate({
      record,
      candidateVersion: '0.1.0+new',
      census,
      candidateDaemonProtocol: CURRENT_ORCAD_DAEMON_PROTOCOL,
      ...(daemons ? { hostDaemonProtocols: daemons } : {})
    })

  it('updates past a proven-dead incumbent once the candidate finds no live daemon', async () => {
    const incumbent = await failedWake(async () => true)
    expect(incumbent.readiness).toBeNull()
    expect(incumbent.census).toMatchObject({ incumbentStopped: true, inProcessSessions: 0 })
    expect(incumbent.census.unansweredBecause).toContain('orca_server_ready')
    expect(plan(incumbent.census, [])).toMatchObject({
      action: 'proceed',
      preservesLiveDaemon: false
    })
    expect(await incumbent.recount()).toBe(incumbent.census)
  })

  it('stays uncounted when the failed incumbent may still be running', async () => {
    const incumbent = await failedWake(async () => false)
    expect(incumbent.census.incumbentStopped).toBeUndefined()
    expect(plan(incumbent.census, [])).toMatchObject({
      action: 'defer',
      code: 'orcad_update_terminal_census_unavailable'
    })
  })

  it('recounts as uncounted once another client started the incumbent', async () => {
    const provenStopped = vi
      .fn<WslOrcadIncumbentDependencies['provenStopped']>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false)
    const incumbent = await failedWake(provenStopped)
    const recounted = await incumbent.recount()
    expect(recounted.incumbentStopped).toBeUndefined()
    expect(plan(recounted, [])).toMatchObject({ action: 'defer' })
  })

  // #72806 QA: an update deferred over the refused incumbent must keep the refusal's verdict.
  it('carries a slot guard refusal, worded once, to the deferral', async () => {
    const s2 = new OrcadLaunchBlockedError('S2', false)
    const incumbent = await failedWake(async () => true, s2)
    expect(incumbent.launchBlocked).toBe(s2)
    expect(incumbent.census.unansweredBecause).toBe(s2.message)
  })

  it.each([
    ['cannot be proven stopped', async () => false],
    [
      'stop proof fails',
      async (): Promise<boolean> => {
        throw new Error('probe UNKNOWN')
      }
    ]
  ] as const)('carries the refusal when the slot %s', async (_case, provenStopped) => {
    const s2 = new OrcadLaunchBlockedError('S2', false)
    const incumbent = await failedWake(provenStopped, s2)
    expect(incumbent.launchBlocked).toBe(s2)
    expect(incumbent.census.unansweredBecause).toBe(s2.message)
  })

  // The launch error carries an orcad.log tail; that must not reach the deferral reason or the UI.
  it('names the failed start by its first line only', async () => {
    const tail = 'Last lines of orcad.log:\nsecret-ish log line'
    const incumbent = await failedWake(async () => true, new Error(`${'x'.repeat(400)}\n${tail}`))
    const because = incumbent.census.unansweredBecause ?? ''
    expect(because).not.toContain('orcad.log')
    expect(because.length).toBeLessThan(400)
  })
})
