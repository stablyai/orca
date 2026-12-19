import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { FLEET_HISTORY_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { HostUsageStatusSegment } from './HostUsageStatusSegment'
import { setHostUsageSectionOpen } from './host-usage-fleet-expanded'
import {
  HOST_USAGE_FIXTURE_HISTORY,
  HOST_USAGE_FIXTURE_SNAPSHOT,
  HOST_USAGE_FIXTURE_STATUS
} from './host-usage-fixture-fleet'

function setup(): void {
  setLocalRuntimeCapabilitiesForTests([FLEET_HISTORY_RUNTIME_CAPABILITY])
  for (const key of ['machines', 'pools', 'pool:ci-pool']) {
    setHostUsageSectionOpen(key, true)
  }
  const runtime: unknown = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...(typeof runtime === 'object' ? runtime : {}),
    call: async ({ method }: { method: string }) => {
      switch (method) {
        case 'status.get':
          return { ok: true, result: HOST_USAGE_FIXTURE_STATUS }
        case 'orchestration.fleetSnapshot':
          return { ok: true, result: HOST_USAGE_FIXTURE_SNAPSHOT }
        case 'orchestration.fleetHistory':
          return { ok: true, result: HOST_USAGE_FIXTURE_HISTORY }
        default:
          return { ok: false, error: { code: 'method_not_found', message: method } }
      }
    }
  })
  useAppStore.setState((s) => ({
    settings: s.settings ? { ...s.settings, experimentalFleetDashboard: true } : s.settings
  }))
}

export const hostUsagePopover = defineFixture({
  width: 360,
  setup,
  render: () => (
    <div className="flex h-[900px] items-end justify-end">
      <HostUsageStatusSegment />
    </div>
  ),
  interact: async (frame: HTMLElement) => {
    for (let i = 0; i < 60; i++) {
      const trigger = frame.querySelector<HTMLButtonElement>('button[data-host-usage-segment]')
      if (trigger) {
        trigger.click()
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      const popover = document.querySelector('[data-slot="popover-content"]')
      if (popover?.querySelector('[data-host-usage-host] [data-fleet-activity]')) {
        break
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
