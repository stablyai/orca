import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { renderResourceUsageSummary } from './resource-usage-popover-summary'
import { ResourceUsageStatusSegment } from '../ResourceUsageStatusSegment'
import type { MemorySnapshot } from '../../../../../../shared/diagnostics/process-stats-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

const GiB = 1024 * 1024 * 1024
const MiB = 1024 * 1024
const HOST_36_GB = 36 * GiB

const typicalOwnerSplit = {
  orca: { memory: Math.round(1.92 * GiB) },
  browsers: { memory: Math.round(4 * GiB) },
  agents: { memory: Math.round(13.54 * GiB) },
  yourProcesses: { memory: Math.round(30.1 * MiB) }
}

const lightOwnerSplit = {
  orca: { memory: Math.round(1.1 * GiB) },
  agents: { memory: Math.round(420 * MiB) },
  yourProcesses: { memory: 0 }
}

const overRamOwnerSplit = {
  orca: { memory: 8 * GiB },
  agents: { memory: 29 * GiB },
  yourProcesses: { memory: 3 * GiB }
}

const longLabelOverrides: Record<string, string> = {
  'resourceManager.memory': 'Speicherauslastung',
  'resourceManager.owner.orca': 'Orca-App',
  'resourceManager.owner.browser': 'Browser-Tabs',
  'resourceManager.owner.agents': 'KI-Agenten',
  'resourceManager.owner.otherTerminals': 'Weitere Terminalprozesse'
}

const longLabelTranslate: Translate = (key, fallback, options) =>
  longLabelOverrides[key] ?? translate(key, fallback, options)

export const ownerBreakdown = defineFixture({
  // Popover is 26rem (416px) wide; the frame adds 16px padding on each side.
  width: 448,
  render: () =>
    renderResourceUsageSummary({
      ownerSplit: typicalOwnerSplit,
      hostTotalMemory: HOST_36_GB,
      commitBadgeLabel: null,
      commitToneClass: null
    })
})

export const lightUsage = defineFixture({
  width: 448,
  render: () =>
    renderResourceUsageSummary({
      ownerSplit: lightOwnerSplit,
      hostTotalMemory: HOST_36_GB,
      commitBadgeLabel: null,
      commitToneClass: null
    })
})

export const unknownCapacity = defineFixture({
  width: 448,
  render: () =>
    renderResourceUsageSummary({
      ownerSplit: typicalOwnerSplit,
      commitBadgeLabel: null,
      commitToneClass: null
    })
})

export const overRamUsage = defineFixture({
  width: 448,
  render: () =>
    renderResourceUsageSummary({
      ownerSplit: overRamOwnerSplit,
      hostTotalMemory: HOST_36_GB,
      commitBadgeLabel: '34.20 GB',
      commitToneClass: 'text-destructive'
    })
})

// Thirteen agent sessions, each running the same two MCP servers under node.
const repeatedHelperPrograms = [
  { name: 'node', processes: 39, sessions: 13, memory: Math.round(4.3 * GiB) },
  { name: 'claude', processes: 13, sessions: 13, memory: Math.round(2 * GiB) },
  { name: 'python', processes: 3, sessions: 2, memory: Math.round(96 * MiB) }
]

export const programBreakdown = defineFixture({
  width: 448,
  render: () =>
    renderResourceUsageSummary({
      ownerSplit: typicalOwnerSplit,
      hostTotalMemory: HOST_36_GB,
      programs: repeatedHelperPrograms,
      commitBadgeLabel: null,
      commitToneClass: null
    })
})

/** Focusing the heading opens the hint that explains why helpers repeat per session. */
export const programBreakdownHint = defineFixture({
  width: 448,
  render: () =>
    renderResourceUsageSummary({
      ownerSplit: typicalOwnerSplit,
      hostTotalMemory: HOST_36_GB,
      programs: repeatedHelperPrograms,
      commitBadgeLabel: null,
      commitToneClass: null
    }),
  interact: async (frame) => {
    const heading = frame.querySelector<HTMLElement>('span[tabindex="0"]')
    heading?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    heading?.focus()
    // The shared tooltip opens after a 600 ms delay.
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
})

export const narrowProgramBreakdown = defineFixture({
  width: 352,
  render: () =>
    renderResourceUsageSummary({
      ownerSplit: typicalOwnerSplit,
      hostTotalMemory: HOST_36_GB,
      programs: [
        ...repeatedHelperPrograms.slice(0, 2),
        { name: 'a-very-long-helper-executable-name', processes: 1, sessions: 1, memory: 512 * MiB }
      ],
      commitBadgeLabel: null,
      commitToneClass: null
    })
})

export const narrowLongLabels = defineFixture({
  // The fixture frame adds 16px on each side of the 320px summary.
  width: 352,
  render: () =>
    renderResourceUsageSummary(
      {
        ownerSplit: typicalOwnerSplit,
        hostTotalMemory: HOST_36_GB,
        commitBadgeLabel: null,
        commitToneClass: null
      },
      longLabelTranslate
    )
})

const windowsSnapshot: MemorySnapshot = {
  app: {
    cpu: 138,
    memory: 2147483648,
    main: { cpu: 38, memory: 536870912 },
    renderer: { cpu: 100, memory: 1610612736 },
    other: { cpu: 0, memory: 0 },
    history: []
  },
  worktrees: [],
  host: {
    totalMemory: 17179869184,
    freeMemory: 8589934592,
    availableMemory: 8589934592,
    availableMemorySource: 'free-memory',
    usedMemory: 8589934592,
    memoryUsagePercent: 50,
    cpuCoreCount: 8,
    loadAverage1m: 0
  },
  processMemoryMetric: 'working-set',
  processCommitMetric: 'private-bytes',
  totalCpu: 138,
  totalMemory: 2147483648,
  totalPrivateMemory: 3221225472,
  collectedAt: 1
}

const typicalPopoverSnapshot: MemorySnapshot = {
  app: {
    cpu: 0.4,
    memory: typicalOwnerSplit.orca.memory,
    main: { cpu: 0.1, memory: Math.round(1 * GiB) },
    renderer: { cpu: 0.3, memory: Math.round(0.92 * GiB) },
    other: { cpu: 0, memory: 0 },
    history: []
  },
  browserProcesses: {
    cpu: 1.1,
    memory: typicalOwnerSplit.browsers.memory
  },
  agentProcesses: {
    cpu: 4.2,
    memory: typicalOwnerSplit.agents.memory
  },
  worktrees: [
    {
      worktreeId: 'ws-orca',
      worktreeName: 'orca',
      repoId: 'repo-orca',
      repoName: 'orca',
      cpu: 0,
      memory: typicalOwnerSplit.yourProcesses.memory,
      sessions: [
        {
          sessionId: 'term-1',
          paneKey: null,
          pid: 4201,
          cpu: 0,
          memory: typicalOwnerSplit.yourProcesses.memory
        }
      ],
      history: []
    }
  ],
  host: {
    totalMemory: HOST_36_GB,
    freeMemory: 8 * GiB,
    availableMemory: 14 * GiB,
    availableMemorySource: 'free-memory',
    usedMemory: 22 * GiB,
    memoryUsagePercent: 61,
    cpuCoreCount: 14,
    loadAverage1m: 2.1
  },
  processMemoryMetric: 'footprint',
  totalCpu: 5.7,
  totalMemory:
    typicalOwnerSplit.orca.memory +
    typicalOwnerSplit.browsers.memory +
    typicalOwnerSplit.agents.memory +
    typicalOwnerSplit.yourProcesses.memory,
  collectedAt: 1
}

const crowdedSnapshot: MemorySnapshot = {
  ...windowsSnapshot,
  worktrees: Array.from({ length: 15 }, (_, index) => ({
    worktreeId: `workspace-${index + 1}`,
    worktreeName: `Workspace ${index + 1}`,
    repoId: 'fixture-project',
    repoName: 'Project',
    cpu: 0,
    memory: 0,
    sessions: [],
    history: []
  }))
}

export const typicalPopover = defineFixture({
  width: 448,
  store: { memorySnapshot: typicalPopoverSnapshot, workspaceSessionReady: true },
  setup: () => {
    window.api.memory.getSnapshot = async () => typicalPopoverSnapshot
    window.api.pty.listSessions = async () => []
  },
  render: () => (
    <div className="flex h-96 items-end justify-end">
      <ResourceUsageStatusSegment />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
  }
})

export const stalePopover = defineFixture({
  ...typicalPopover,
  setup: () => {
    typicalPopover.setup?.()
    window.api.pty.listSessions = async () => {
      throw new Error('Fixture PTY inventory unavailable')
    }
  }
})

export const shortWindowPopover = defineFixture({
  width: 440,
  store: { memorySnapshot: crowdedSnapshot, workspaceSessionReady: true },
  setup: () => {
    window.api.memory.getSnapshot = async () => crowdedSnapshot
    window.api.pty.listSessions = async () => []
  },
  render: () => (
    <div className="flex h-90 items-end justify-end">
      <ResourceUsageStatusSegment />
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
    await new Promise(requestAnimationFrame)
    const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')
    if (popover) {
      popover.style.maxHeight = '320px'
    }
  }
})

export const shortWindowOrphanCleanup = defineFixture({
  ...shortWindowPopover,
  setup: () => {
    shortWindowPopover.setup?.()
    window.api.pty.listSessions = async () => [
      { id: 'fixture-orphan', cwd: '/workspace', title: 'Terminal', agentOwnership: 'absent' }
    ]
  }
})
