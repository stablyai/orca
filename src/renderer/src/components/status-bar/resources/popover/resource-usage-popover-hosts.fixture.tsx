import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ResourceUsageStatusSegment } from '../ResourceUsageStatusSegment'
import type {
  MemorySnapshot,
  WorktreeMemory
} from '../../../../../../shared/diagnostics/process-stats-types'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { makeWorktree } from '../../../../store/slices/worktrees/worktree.test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

// Made-up hosts and projects: this computer, two paired servers (one too old to list workspaces) and an SSH host.
const GiB = 1024 * 1024 * 1024
const MiB = 1024 * 1024

function sample(
  repoId: string,
  repoName: string,
  id: string,
  name: string,
  mb: number,
  cpu: number
): WorktreeMemory {
  return {
    worktreeId: id,
    worktreeName: name,
    repoId,
    repoName,
    cpu,
    memory: Math.round(mb * MiB),
    sessions: [],
    chats: [
      {
        agentSessionId: `chat-${id}`,
        agent: 'claude',
        name: `Work on ${name}`,
        cpu,
        memory: Math.round(mb * MiB)
      }
    ],
    history: []
  }
}

const LOCAL_SNAPSHOT: MemorySnapshot = {
  host: {
    totalMemory: 36 * GiB,
    freeMemory: 8 * GiB,
    availableMemory: 14 * GiB,
    availableMemorySource: 'free-memory',
    usedMemory: 22 * GiB,
    memoryUsagePercent: 61,
    cpuCoreCount: 14,
    loadAverage1m: 2.1
  },
  processMemoryMetric: 'footprint',
  collectedAt: 1,
  app: {
    cpu: 3.1,
    memory: Math.round(1.2 * GiB),
    main: { cpu: 1, memory: 300 * MiB },
    renderer: { cpu: 2, memory: 700 * MiB },
    other: { cpu: 0.1, memory: Math.round(0.2 * GiB) },
    history: []
  },
  agentProcesses: { cpu: 0, memory: 0 },
  worktrees: [sample('repo-atlas', 'atlas-web', 'repo-atlas::/work/atlas', 'main', 640, 12.4)],
  totalCpu: 15.5,
  totalMemory: Math.round(1.8 * GiB)
}

const SERVER_SAMPLES: WorktreeMemory[] = [
  sample('repo-api', 'billing-api', 'repo-api::/srv/api', 'main', 2300, 41),
  sample('repo-api', 'billing-api', 'repo-api::/srv/api-retry', 'retry-webhooks', 820, 6.5)
]

const PTYS: PtyListedSession[] = [
  {
    id: 'term-gpu-1',
    incarnationId: 'inc-gpu',
    fencedTermination: true,
    cwd: '/srv/train',
    title: 'train.py',
    worktreeId: 'repo-train::/srv/train',
    agentOwnership: 'absent'
  }
]

function environment(id: string, name: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: 'default',
    endpoints: []
  }
}

function hostStatus(
  machineName: string,
  totalGib: number,
  freeGib: number,
  cpus: number,
  load1: number
): Record<string, unknown> {
  return {
    machineName,
    hostResources: {
      ramTotalMib: totalGib * 1024,
      ramAvailableMib: freeGib * 1024,
      cpuCount: cpus,
      load1,
      diskFreeMib: 200 * 1024,
      pnpmStore: true
    }
  }
}

function repo(id: string, displayName: string, host: Partial<Repo> = {}): Repo {
  return {
    id,
    displayName,
    path: `/work/${displayName}`,
    badgeColor: '#4f46e5',
    addedAt: 0,
    ...host
  }
}

function tab(id: string, worktreeId: string, ptyId: string, title: string): TerminalTab {
  return {
    id,
    worktreeId,
    ptyId,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function stubHosts(): void {
  window.api.memory.getSnapshot = async () => LOCAL_SNAPSHOT
  window.api.pty.listSessions = async () => PTYS
  const runtime: unknown = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...(typeof runtime === 'object' ? runtime : {}),
    call: async ({ method }: { method: string }) =>
      method === 'status.get'
        ? { ok: true, result: hostStatus('studio-laptop', 36, 14, 14, 2.1) }
        : { ok: false, error: { code: 'runtime_error', message: method } }
  })
  const environments: unknown = window.api.runtimeEnvironments
  Reflect.set(window.api, 'runtimeEnvironments', {
    ...(typeof environments === 'object' ? environments : {}),
    call: async ({ selector, method }: { selector: string; method: string }) => {
      if (method === 'status.get') {
        const usage =
          selector === 'build-box'
            ? hostStatus('build-box', 64, 22, 32, 11.5)
            : hostStatus('legacy-runner', 16, 9, 8, 0.4)
        return {
          ok: true,
          result: { ...createCompatibleRuntimeStatusResponse(selector).result, ...usage }
        }
      }
      if (method === 'diagnostics.memory' && selector === 'build-box') {
        return { ok: true, result: { worktrees: SERVER_SAMPLES } }
      }
      return { ok: false, error: { code: 'method_not_found', message: method } }
    }
  })
}

const byHostFixture = {
  width: 412,
  store: {
    workspaceSessionReady: true,
    memorySnapshot: LOCAL_SNAPSHOT,
    runtimeEnvironments: [
      environment('build-box', 'build-box'),
      environment('legacy', 'legacy-runner')
    ],
    sshTargetLabels: new Map([['gpu-ssh', 'gpu-rig']]),
    repos: [
      repo('repo-atlas', 'atlas-web'),
      repo('repo-api', 'billing-api', { executionHostId: 'runtime:build-box' }),
      repo('repo-old', 'reports', { executionHostId: 'runtime:legacy' }),
      repo('repo-train', 'trainer', { connectionId: 'gpu-ssh' })
    ],
    worktreesByRepo: {
      'repo-atlas': [
        makeWorktree({
          id: 'repo-atlas::/work/atlas',
          repoId: 'repo-atlas',
          displayName: 'main',
          path: '/work/atlas',
          isMainWorktree: true
        })
      ],
      'repo-api': [
        makeWorktree({
          id: 'repo-api::/srv/api',
          repoId: 'repo-api',
          displayName: 'main',
          path: '/srv/api',
          isMainWorktree: true
        }),
        makeWorktree({
          id: 'repo-api::/srv/api-retry',
          repoId: 'repo-api',
          displayName: 'retry-webhooks',
          path: '/srv/api-retry'
        })
      ],
      'repo-old': [
        makeWorktree({
          id: 'repo-old::/srv/reports',
          repoId: 'repo-old',
          displayName: 'main',
          path: '/srv/reports',
          isMainWorktree: true
        })
      ],
      'repo-train': [
        makeWorktree({
          id: 'repo-train::/srv/train',
          repoId: 'repo-train',
          displayName: 'main',
          path: '/srv/train',
          isMainWorktree: true
        })
      ]
    },
    tabsByWorktree: {
      'repo-train::/srv/train': [tab('tab-gpu', 'repo-train::/srv/train', 'term-gpu-1', 'train.py')]
    }
  },
  render: () => (
    <div className="flex h-[640px] items-end justify-end">
      <ResourceUsageStatusSegment />
    </div>
  ),
  interact: async (frame: HTMLElement) => {
    frame.querySelector<HTMLButtonElement>('button[data-resource-manager-trigger]')?.click()
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame)
      const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')
      if (popover?.querySelector('[data-resource-host]')) {
        popover.style.width = '380px'
        popover.style.maxHeight = '600px'
        break
      }
    }
    // Leave time for each host's usage reading.
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
}

function pickHost(hostId: string | null): () => void {
  return () => {
    stubHosts()
    if (hostId) {
      window.sessionStorage.setItem('orca.statusBar.resources.host', hostId)
    } else {
      window.sessionStorage.removeItem('orca.statusBar.resources.host')
    }
  }
}

export const pickedThisComputer380 = defineFixture({ ...byHostFixture, setup: pickHost(null) })

export const pickedServer380 = defineFixture({
  ...byHostFixture,
  setup: pickHost('runtime:build-box')
})

export const pickedOldServer380 = defineFixture({
  ...byHostFixture,
  setup: pickHost('runtime:legacy')
})
