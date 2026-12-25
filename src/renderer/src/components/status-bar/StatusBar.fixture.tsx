import { useLayoutEffect } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { useAppStore } from '../../store'
import { StatusBar } from './StatusBar'

function LocalResourcesFixture(): React.JSX.Element {
  useLayoutEffect(() => {
    const original = window.api.memory.readLocalSystemUsage
    window.api.memory.readLocalSystemUsage = async () => ({
      cpuPercent: 2,
      memory: { usedKiB: 13 * 1024 ** 2, totalKiB: 64 * 1024 ** 2 }
    })
    return () => {
      window.api.memory.readLocalSystemUsage = original
    }
  }, [])
  return <StatusBar floatingTerminalOpen={false} />
}

export const localResources = defineFixture({
  width: 720,
  store: {
    settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' },
    statusBarVisible: true,
    statusBarItems: ['codex', 'resource-usage', 'ports', 'ssh'],
    detectedAgentIds: ['codex'],
    ensureDetectedAgents: async () => ['codex']
  },
  setup: () => {
    const now = Date.now()
    useAppStore.setState(({ rateLimits }) => ({
      rateLimits: {
        ...rateLimits,
        codex: {
          provider: 'codex',
          status: 'ok',
          error: null,
          updatedAt: now,
          session: {
            usedPercent: 12,
            windowMinutes: 300,
            resetsAt: now + 2 * 3_600_000,
            resetDescription: null
          },
          weekly: null
        }
      }
    }))
  },
  render: () => <LocalResourcesFixture />,
  interact: async (frame) => {
    const deadline = performance.now() + 10_000
    while (
      !frame
        .querySelector('[data-resource-manager-trigger]')
        ?.textContent?.includes('CPU 2% · RAM 20%')
    ) {
      if (performance.now() > deadline) {
        throw new Error('Local system usage did not appear')
      }
      await new Promise(requestAnimationFrame)
    }
  }
})
