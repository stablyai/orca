import { defineFixture } from '../../component-fixtures/component-fixture'
import { MachineHealthCard } from './MachineHealthCard'
import { parseClaudeLimits } from './quibo-claude-limits'
import type { QuiboClaudeLimits, QuiboComputerOption } from './quibo-shell-types'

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

export const orgAgentsAndSlots = defineFixture({
  width: 360,
  render: () => (
    <MachineHealthCard
      computer={computer}
      health={health}
      orgName="Acme Robotics"
      agents={{ state: 'known', running: 4, waiting: 1 }}
    />
  )
})

const DAY = 86_400_000
const limitsCard = (claudeLimits: QuiboClaudeLimits) =>
  defineFixture({
    width: 360,
    render: () => (
      <MachineHealthCard
        computer={computer}
        health={health}
        orgName="Acme Robotics"
        agents={{ state: 'none' }}
        claudeLimits={claudeLimits}
      />
    )
  })
const limits = (percent: number, reset: number, read: number) =>
  parseClaudeLimits({
    rateLimits: {
      claude: {
        session: { usedPercent: percent, resetsAt: Date.now() + reset },
        weekly: { usedPercent: 12, resetsAt: Date.now() + 3 * DAY },
        updatedAt: Date.now() - read
      }
    }
  })

export const limitsCurrent = limitsCard(limits(91, DAY / 12, 60_000))
export const limitsRead2hAgo = limitsCard(limits(91, DAY / 12, DAY / 12))
export const limitsResetSince = limitsCard(limits(99, -DAY / 24, DAY / 6))
