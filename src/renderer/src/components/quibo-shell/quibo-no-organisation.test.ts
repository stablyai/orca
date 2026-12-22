import { describe, expect, it } from 'vitest'
import { hasConfirmedNoOrganisation } from './quibo-no-organisation'
import type { QuiboComputerConnection, QuiboMachineOverview } from './quibo-shell-types'

const confirmed = {
  connection: 'connected',
  loading: false,
  failed: false,
  answered: true,
  orgCount: 0,
  fleet: null
} as const

function machine(connection: QuiboComputerConnection, orgsAnswered: boolean): QuiboMachineOverview {
  return {
    computer: {
      id: 'mini',
      label: 'Mini',
      subtitle: '',
      target: { kind: 'environment', environmentId: 'mini' },
      online: connection === 'connected',
      connection,
      transport: 'tailnet',
      isLocal: false,
      address: null
    },
    health: null,
    orgs: [],
    orgsAnswered,
    snapshot: null,
    otherOrgSnapshots: [],
    claudeLimits: {
      fiveHourPercent: null,
      fiveHourReset: null,
      weeklyPercent: null,
      weeklyReset: null
    }
  }
}

describe('hasConfirmedNoOrganisation', () => {
  it('needs an answer from the selected computer', () => {
    expect(hasConfirmedNoOrganisation(confirmed)).toBe(true)
    expect(hasConfirmedNoOrganisation({ ...confirmed, orgCount: 1 })).toBe(false)
    expect(hasConfirmedNoOrganisation({ ...confirmed, loading: true })).toBe(false)
    expect(hasConfirmedNoOrganisation({ ...confirmed, failed: true })).toBe(false)
    expect(hasConfirmedNoOrganisation({ ...confirmed, answered: false })).toBe(false)
    for (const connection of ['connecting', 'reconnecting', 'offline'] as const) {
      expect(hasConfirmedNoOrganisation({ ...confirmed, connection })).toBe(false)
    }
  })

  it('needs an answer from every computer when all of them are in view', () => {
    const answered = machine('connected', true)
    expect(hasConfirmedNoOrganisation({ ...confirmed, fleet: [answered] })).toBe(true)
    expect(
      hasConfirmedNoOrganisation({ ...confirmed, fleet: [answered, machine('connected', false)] })
    ).toBe(false)
    expect(
      hasConfirmedNoOrganisation({ ...confirmed, fleet: [answered, machine('offline', true)] })
    ).toBe(false)
  })
})
