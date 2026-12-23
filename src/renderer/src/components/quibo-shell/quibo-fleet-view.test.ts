import { describe, expect, it } from 'vitest'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { readFleetView, startComputerId } from './quibo-fleet-view'
import { UNKNOWN_CLAUDE_LIMITS } from './quibo-claude-limits'
import type { QuiboComputerConnection, QuiboMachineOverview } from './quibo-shell-types'

const org = (name: string): QuiboOrgSummary => ({
  id: name,
  name,
  initials: name[0],
  engineUrl: '',
  online: true,
  needsYouCount: 0,
  openTasksCount: 0,
  runningAgentsCount: 0,
  error: null
})

function machine(
  id: string,
  orgs: readonly string[],
  connection: QuiboComputerConnection = 'connected',
  answered = true
): QuiboMachineOverview {
  const isLocal = id === 'local'
  return {
    computer: {
      id,
      label: id,
      subtitle: '',
      target: isLocal ? { kind: 'local' } : { kind: 'environment', environmentId: id },
      online: connection === 'connected',
      connection,
      transport: isLocal ? 'local' : 'lan',
      isLocal,
      address: null
    },
    health: null,
    orgs: orgs.map(org),
    orgsAnswered: answered,
    orgsChecked: answered,
    snapshot: null,
    otherOrgSnapshots: [],
    claudeLimits: UNKNOWN_CLAUDE_LIMITS
  }
}

describe('startComputerId', () => {
  it('starts on every computer when one is paired, also while it is not connected yet', () => {
    expect(startComputerId([machine('local', ['Acme', 'Side'])])).toBe('local')
    expect(startComputerId([machine('local', ['Acme', 'Side']), machine('mini', [])])).toBe('all')
    expect(
      startComputerId([machine('local', ['Acme']), machine('mini', [], 'offline', false)])
    ).toBe('all')
    expect(startComputerId([machine('local', []), machine('mini', [], 'offline', false)])).toBe(
      'local'
    )
  })
})

describe('readFleetView', () => {
  it('acts for an organisation only on a computer that has it', () => {
    const fleet = [machine('local', ['Acme']), machine('mini', ['Globex', 'Acme'])]
    expect(readFleetView(fleet, null)).toMatchObject({ orgName: 'Acme' })
    expect(readFleetView(fleet, null).home?.computer.id).toBe('local')
    expect(readFleetView(fleet, 'Globex').home?.computer.id).toBe('mini')
  })

  it('keeps the selection while a computer is away, and ends it once every one says it is gone', () => {
    const away = [machine('local', ['Acme']), machine('mini', ['Globex'], 'offline')]
    expect(readFleetView(away, 'Globex')).toMatchObject({ orgName: 'Globex' })
    const unread = [machine('local', ['Acme']), machine('mini', [], 'connected', false)]
    expect(readFleetView(unread, 'Globex')).toMatchObject({ orgName: 'Globex', home: null })
    const gone = [machine('local', ['Acme']), machine('mini', [])]
    expect(readFleetView(gone, 'Globex')).toMatchObject({ orgName: 'Acme' })
  })

  it('waits for this computer before it chooses an organisation', () => {
    const local = { ...machine('local', []), orgsAnswered: false, orgsChecked: false }
    expect(readFleetView([local, machine('mini', ['Globex'])], null).orgName).toBeNull()
  })
})
