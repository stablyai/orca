import { defineFixture } from '../../component-fixtures/component-fixture'
import { MachineHealthCard } from './MachineHealthCard'
import type { QuiboComputerOption } from './quibo-shell-types'

const computer: QuiboComputerOption = {
  id: 'mini',
  label: 'Mac mini',
  subtitle: 'Local',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: '100.110.82.11'
}

const health = {
  hostname: 'Mac mini',
  address: '100.110.82.11',
  cpuPercent: 88,
  memoryUsedGb: 10.1,
  memoryTotalGb: 16,
  memoryFreeGb: 5.9,
  memoryFreePercent: 37,
  workerSlotsActive: 0,
  workerSlotsMax: 5,
  engineOnline: true,
  notionConnected: true
}

export const engineZeroSessionsFour = defineFixture({
  width: 360,
  render: () => <MachineHealthCard computer={computer} health={health} workerSlotsActive={4} />
})
