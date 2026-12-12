import { ModelRoutingPolicyEditor } from './ModelRoutingPolicySection'
import type { ModelRoutingPolicy } from '../../../../../shared/agent-accounts/model-routing-policy'
import { GeminiCapacityRoutingControl } from './GeminiCapacityRoutingOption'
import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AccountCapacityDashboard, type CapacityDashboardRow } from './AccountCapacityDashboard'

const now = Date.UTC(2026, 11, 11, 12)
const rows: CapacityDashboardRow[] = [
  {
    id: 'personal',
    provider: 'claude',
    name: 'Personal Claude',
    reading: {
      provider: 'claude',
      status: 'ok',
      error: null,
      updatedAt: now,
      session: null,
      weekly: {
        usedPercent: 75,
        windowMinutes: 10080,
        resetsAt: now + 86_400_000,
        resetDescription: null
      }
    }
  },
  {
    id: 'work',
    provider: 'claude',
    name: 'Work Claude',
    budget: {
      windows: {
        weekly: { minimumPercent: 20, otherUsePerDayPercent: 5, inFlightPercent: 0 }
      }
    },
    reading: {
      provider: 'claude',
      status: 'ok',
      error: null,
      updatedAt: now,
      session: null,
      weekly: {
        usedPercent: 40,
        windowMinutes: 10080,
        resetsAt: now + 2 * 86_400_000,
        resetDescription: null
      }
    }
  }
]
function Dashboard() {
  const [accounts, setAccounts] = useState(rows)
  const [routing, setRouting] = useState(true)
  const [gemini, setGemini] = useState(true)
  const [policy, setPolicy] = useState<ModelRoutingPolicy>({
    enabled: true,
    defaultTask: 'complex',
    candidates: [
      {
        id: 'fixture-best',
        provider: 'codex',
        model: 'fixture-best',
        quality: 4,
        relativeCost: 3,
        evidence: 'Representative difficult-task checks passed',
        approved: true
      }
    ]
  })
  return (
    <div className="space-y-3">
      <AccountCapacityDashboard
        now={now}
        rows={accounts}
        routingEnabled={routing}
        setRouting={async (enabled) => setRouting(enabled)}
        save={async (row, budget) => {
          setAccounts((previous) =>
            previous.map((entry) => (entry.id === row.id ? { ...entry, budget } : entry))
          )
        }}
      />
      <ModelRoutingPolicyEditor policy={policy} save={async (next) => setPolicy(next)} />
      <GeminiCapacityRoutingControl
        enabled={gemini}
        onChange={async (enabled) => setGemini(enabled)}
      />
    </div>
  )
}
export const desktop = defineFixture({ width: 640, render: () => <Dashboard /> })
export const mobile = defineFixture({ width: 360, render: () => <Dashboard /> })

export const editWork = defineFixture({
  width: 640,
  render: () => <Dashboard />,
  interact: (frame) => {
    frame.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')[1]?.click()
  }
})

function PolicyFixture() {
  const [policy, setPolicy] = useState<ModelRoutingPolicy>({
    enabled: true,
    defaultTask: 'complex',
    candidates: [
      {
        id: 'fixture-best',
        provider: 'codex',
        model: 'fixture-best',
        quality: 4,
        relativeCost: 3,
        evidence: 'Difficult-task review passed',
        approved: true
      }
    ]
  })
  return <ModelRoutingPolicyEditor policy={policy} save={async (next) => setPolicy(next)} />
}
export const modelPolicyDesktop = defineFixture({ width: 640, render: () => <PolicyFixture /> })
export const modelPolicyMobile = defineFixture({ width: 360, render: () => <PolicyFixture /> })
