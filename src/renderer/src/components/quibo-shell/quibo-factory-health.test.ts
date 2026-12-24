import { expect, it } from 'vitest'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import { healthRows, type HealthReading } from './quibo-factory-health'

const machine = (id: string, name: string) => ({
  id,
  name,
  kind: 'computer' as const,
  runAgents: false,
  online: true,
  lastSeenAt: null,
  blockedReason: null,
  maxConcurrent: null
})
const machines = [machine('m1', 'Studio.local'), machine('m2', 'Laptop')]

function reading(id: string, name: string, actorMachineId: string): HealthReading {
  const org = {
    id: 'acme',
    name: 'Acme',
    initials: 'A',
    engineUrl: '',
    online: true,
    needsYouCount: 0,
    openTasksCount: 0,
    runningAgentsCount: 0,
    error: null
  }
  const snapshot: QuiboOrgSnapshot = {
    org,
    online: true,
    error: null,
    actorKind: 'person',
    actorMachineId,
    notionConnected: false,
    notionDataSourceName: null,
    tickets: [],
    approvals: [],
    claims: [],
    machines,
    projects: [],
    syncedAt: ''
  }
  return {
    computer: {
      id,
      label: name,
      subtitle: '',
      target: { kind: 'environment', environmentId: id },
      online: true,
      connection: 'connected',
      transport: 'lan',
      isLocal: false,
      address: null
    },
    name,
    snapshot,
    state: 'ready',
    error: null,
    health: null,
    healthChecking: false
  }
}

const pairs = (readings: HealthReading[]) =>
  healthRows(readings).map(({ key, machine }) => [key, machine?.id])

it('finds a computer that the engine lists under another name by its own token', () => {
  expect(pairs([reading('a', 'Studio', 'm1'), reading('b', 'Someones-Air', 'm2')])).toEqual([
    ['a', 'm1'],
    ['b', 'm2']
  ])
})

it('does not take a computer for another one whose token it holds', () => {
  expect(pairs([reading('b', 'Someones-Air', 'm1'), reading('a', 'Studio', 'm1')])).toEqual([
    ['b', undefined],
    ['a', 'm1'],
    ['machine:m2', 'm2']
  ])
})
