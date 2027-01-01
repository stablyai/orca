import { defineFixture } from '../../component-fixtures/component-fixture'
import { defaultHeavyCommandPolicy } from '../../../../shared/host-workloads/heavy-command-policy'
import type { HeavyCommandQueueStatus } from '../../../../shared/host-workloads/heavy-command-types'
import { HeavyCommandQueueView } from './HeavyCommandQueueView'
import { renderResourceUsageSummary } from '../status-bar/resources/popover/resource-usage-popover-summary'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ResourceUsageStatusSegment } from '../status-bar/resources/ResourceUsageStatusSegment'
import type { MemorySnapshot } from '../../../../shared/diagnostics/process-stats-types'
import { HEAVY_COMMAND_RUNTIME_CAPABILITY } from '../../../../shared/host-workloads/heavy-command-types'

const status: HeavyCommandQueueStatus = {
  policy: defaultHeavyCommandPolicy(16 * 1024 ** 3),
  pressure: {
    totalMemoryBytes: 16 * 1024 ** 3,
    availableMemoryBytes: 8 * 1024 ** 3,
    compressedMemoryBytes: 0,
    swapTotalBytes: 4 * 1024 ** 3,
    swapFreeBytes: 3 * 1024 ** 3,
    swapKind: 'swap',
    freeDiskBytes: 100 * 1024 ** 3,
    collectedAt: 1
  },
  occupiedSlots: 1,
  runningCount: 1,
  queuedCount: 2,
  waitReason: 'capacity',
  jobs: [
    {
      id: 'sample-build',
      sequence: 1,
      ownerPid: 100,
      ownerStartedAtMs: 0,
      processPid: 101,
      kind: 'build',
      label: 'pnpm · build',
      cwd: '/projects/desktop',
      agentSessionId: null,
      terminalHandle: 'worker-a',
      queuedAt: 0,
      startedAt: 1,
      state: 'running',
      position: null
    },
    {
      id: 'sample-test',
      sequence: 2,
      ownerPid: 102,
      ownerStartedAtMs: 0,
      processPid: null,
      kind: 'test',
      label: 'pnpm · test',
      cwd: '/projects/web',
      agentSessionId: null,
      terminalHandle: 'worker-b',
      queuedAt: 0,
      startedAt: null,
      state: 'queued',
      position: 1
    },
    {
      id: 'sample-typecheck',
      sequence: 3,
      ownerPid: 103,
      ownerStartedAtMs: 0,
      processPid: null,
      kind: 'typecheck',
      label: 'pnpm · typecheck',
      cwd: '/projects/api',
      agentSessionId: null,
      terminalHandle: 'worker-c',
      queuedAt: 0,
      startedAt: null,
      state: 'queued',
      position: 2
    }
  ]
}
const summary = () =>
  renderResourceUsageSummary({
    ownerSplit: {
      orca: { memory: 1024 ** 3 },
      browsers: { memory: 1024 ** 3 },
      agents: { memory: 3 * 1024 ** 3 },
      yourProcesses: { memory: 0 }
    },
    hostTotalMemory: 16 * 1024 ** 3,
    commitBadgeLabel: null,
    commitToneClass: null
  })
export const before = defineFixture({
  store: { settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: 'en' } },
  width: 448,
  render: () => (
    <div className="rounded-md border border-border bg-popover text-popover-foreground">
      {summary()}
    </div>
  )
})
export const queueRows = defineFixture({
  store: { settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: 'en' } },
  width: 448,
  render: () => (
    <div className="rounded-md border border-border bg-popover text-popover-foreground">
      {summary()}
      <div className="space-y-2 border-t border-border p-3">
        <p className="text-xs font-medium">Heavy commands · this host</p>
        <HeavyCommandQueueView status={status} busy={false} onControl={() => {}} />
      </div>
    </div>
  )
})
export const narrow = defineFixture({ ...queueRows, width: 352 })
export const memoryPressure = defineFixture({
  width: 448,
  render: () => (
    <HeavyCommandQueueView
      status={{ ...status, waitReason: 'memory' }}
      busy={false}
      onControl={() => {}}
    />
  )
})

const snapshot: MemorySnapshot = {
  app: {
    cpu: 0,
    memory: 1024 ** 3,
    main: { cpu: 0, memory: 1024 ** 3 },
    renderer: { cpu: 0, memory: 0 },
    other: { cpu: 0, memory: 0 },
    history: []
  },
  worktrees: [],
  host: {
    totalMemory: 16 * 1024 ** 3,
    freeMemory: 8 * 1024 ** 3,
    availableMemory: 8 * 1024 ** 3,
    availableMemorySource: 'free-memory',
    usedMemory: 8 * 1024 ** 3,
    memoryUsagePercent: 50,
    cpuCoreCount: 8,
    loadAverage1m: 1
  },
  processMemoryMetric: 'working-set',
  totalCpu: 0,
  totalMemory: 1024 ** 3,
  collectedAt: 1
}

function installQueueHost(): void {
  let current = status
  window.api.memory.getSnapshot = async () => snapshot
  window.api.memory.resourceWindowVisible = async () => true
  window.api.pty.listSessions = async () => []
  window.api.runtime.call = async ({ method, params }) => {
    if (
      method === 'heavyCommands.control' &&
      typeof params === 'object' &&
      params !== null &&
      'id' in params &&
      typeof params.id === 'string' &&
      'action' in params
    ) {
      const id = params.id
      const action = params.action
      const jobs = current.jobs.flatMap((job) =>
        job.id !== id
          ? [job]
          : action === 'cancel'
            ? []
            : [{ ...job, state: 'bypassed' as const, position: null }]
      )
      current = {
        ...current,
        jobs,
        queuedCount: jobs.filter((job) => job.state === 'queued').length,
        occupiedSlots: jobs.filter((job) => job.state === 'running' || job.state === 'starting')
          .length
      }
    }
    return {
      id: 'fixture',
      ok: true,
      _meta: { runtimeId: 'fixture' },
      result:
        method === 'status.get' ? { capabilities: [HEAVY_COMMAND_RUNTIME_CAPABILITY] } : current
    }
  }
}

export const resources = defineFixture({
  width: 448,
  store: {
    settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: 'en' },
    memorySnapshot: snapshot,
    workspaceSessionReady: true
  },
  setup: installQueueHost,
  render: () => (
    <div className="flex h-96 items-end justify-end">
      <ResourceUsageStatusSegment />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
    await new Promise(requestAnimationFrame)
    const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes('Resources')
    )
    tab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await new Promise(requestAnimationFrame)
  }
})

export const after = defineFixture({
  ...resources,
  interact: async (frame) => {
    await resources.interact?.(frame)
    const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes('Commands')
    )
    if (!tab) {
      throw new Error('Commands tab is missing')
    }
    tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    for (let paint = 0; paint < 30; paint++) {
      if (document.body.textContent?.includes('pnpm · build')) {
        return
      }
      await new Promise(requestAnimationFrame)
    }
    throw new Error('Host queue did not render')
  }
})
