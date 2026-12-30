import { describe, expect, it, vi } from 'vitest'
import { emptyOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record'
import { CURRENT_ORCAD_DAEMON_PROTOCOL } from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import { planOrcadUpdate } from '../../managed-server/activation/orcad-update-plan'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { readWslOrcadIncumbent, type WslOrcadIncumbentDependencies } from './wsl-orcad-incumbent'

const record = {
  ...emptyOrcadActivationRecord(),
  active: '0.1.0+old',
  activatedAt: '2026-11-01T00:00:00.000Z'
}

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
})
