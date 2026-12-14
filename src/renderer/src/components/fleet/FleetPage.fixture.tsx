import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { setFleetHostExpanded } from '../../../../shared/orchestration/fleet-dashboard/fleet-expanded-hosts'
import FleetPage from './FleetPage'
import { pretendMacUserAgent, stubSampleFleetRuntime } from './fleet-sample-fixture-runtime'

// The Fleet page on a made-up fleet (fleet-sample-fixture-data.ts).
const settle = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const LISTS = ['local:local', 'local:env-build-box-1'].flatMap((host) => [
  `${host}:agents`,
  `${host}:placed`
])

// The worker sections and the pool start open.
const SECTIONS = ['local:machines', 'local:pooled', 'local:pool:ci-pool']

function setup(): void {
  pretendMacUserAgent()
  stubSampleFleetRuntime()
  // Open lists outlive a fixture in the shot page; each fixture starts collapsed.
  for (const key of LISTS) {
    setFleetHostExpanded(key, false)
  }
  for (const key of SECTIONS) {
    setFleetHostExpanded(key, true)
  }
  useAppStore.setState((s) => ({
    settings: s.settings ? { ...s.settings, experimentalFleetDashboard: true } : s.settings
  }))
}

function click(selector: string): void {
  document.querySelector<HTMLElement>(selector)?.click()
}

function openList(scope: string, title: string): void {
  const trigger = [
    ...document.querySelectorAll<HTMLElement>(`${scope} [data-slot="collapsible-trigger"]`)
  ].find((el) => el.textContent?.startsWith(title))
  trigger?.click()
}

function pickTab(name: string): void {
  const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
    el.textContent?.startsWith(name)
  )
  tab?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  tab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  tab?.click()
}

const page = {
  width: 760,
  setup,
  render: () => (
    <div className="flex h-[880px] flex-col">
      <FleetPage />
    </div>
  )
}

/** The coordinator open: its overview, with Agents and Placed workers folded. */
export const hosts = defineFixture({ ...page, interact: () => settle(800) })

/** Both lists open: this computer's chat workers show working, idle or not available. */
export const hostsListsOpen = defineFixture({
  ...page,
  interact: async () => {
    await settle(600)
    openList('[data-fleet-coordinator]', 'Agents')
    openList('[data-fleet-coordinator]', 'Placed workers')
    await settle(300)
  }
})

/** build-box-1 open: its overview and History, the failed job's hour marked. */
export const vmOpen = defineFixture({
  ...page,
  interact: async () => {
    await settle(600)
    click('[data-fleet-worker="env-build-box-1"] [aria-expanded]')
    await settle(600)
  }
})

/** build-box-1's placed workers open: a coder and a reviewer side by side. */
export const vmPlacedOpen = defineFixture({
  ...page,
  interact: async () => {
    await settle(600)
    click('[data-fleet-worker="env-build-box-1"] [aria-expanded]')
    await settle(300)
    openList('[data-fleet-worker="env-build-box-1"]', 'Placed workers')
    await settle(300)
  }
})

export const pools = defineFixture({
  ...page,
  interact: async () => {
    await settle(500)
    pickTab('Pools')
    await settle(800)
  }
})

/** Kubernetes and pools: the pool's manager on its own line, not counted as a member. */
export const hostsPoolManager = defineFixture({
  ...page,
  interact: async () => {
    await settle(600)
    document.querySelector('[data-fleet-pool-manager]')?.scrollIntoView({ block: 'center' })
    await settle(200)
  }
})

/** VMs and machines folded: its header stays, the pools follow right under it. */
export const hostsMachinesCollapsed = defineFixture({
  ...page,
  interact: async () => {
    await settle(600)
    openList('[data-fleet-coordinator]', 'VMs and machines')
    await settle(300)
    document.querySelector('[data-fleet-pool-manager]')?.scrollIntoView({ block: 'center' })
    await settle(200)
  }
})
