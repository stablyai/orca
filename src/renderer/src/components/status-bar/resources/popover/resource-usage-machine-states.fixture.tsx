import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ResourceUsageStatusSegment } from '../ResourceUsageStatusSegment'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  MemorySnapshot,
  WorktreeMemory
} from '../../../../../../shared/diagnostics/process-stats-types'

// Made-up machines and projects only: studio-mac (this computer), build-box, gpu-west.
const GB = 1024 ** 3
const usage = (cpu: number, gb: number) => ({ cpu, memory: Math.round(gb * GB) })
type Kind = 'local' | 'following' | 'pinned' | 'server' | 'serverPtys' | 'unreachable' | 'update'

function wt(
  repo: string,
  name: string,
  cpu: number,
  gb: number,
  terminals: [string, number, number][],
  chats: [string, number, number][] = []
): WorktreeMemory {
  return {
    worktreeId: `${repo}::/${name}`,
    worktreeName: name,
    repoId: repo,
    repoName: repo,
    ...usage(cpu, gb),
    sessions: terminals.map(([id, c, g], i) => ({
      sessionId: id,
      paneKey: null,
      pid: 100 + i,
      ...usage(c, g)
    })),
    chats: chats.map(([agent, c, g]) => ({
      agentSessionId: `${repo}-${agent}`,
      agent,
      name: null,
      ...usage(c, g)
    })),
    history: []
  }
}

function snapshot(
  totalGb: number,
  orcaGb: number,
  agentsGb: number,
  worktrees: WorktreeMemory[]
): MemorySnapshot {
  return {
    app: {
      ...usage(18, orcaGb),
      main: usage(4, orcaGb / 4),
      renderer: usage(14, orcaGb / 2),
      other: usage(0, orcaGb / 4),
      history: []
    },
    worktrees,
    agentProcesses: usage(0, agentsGb),
    host: {
      totalMemory: totalGb * GB,
      freeMemory: GB,
      availableMemory: GB,
      availableMemorySource: 'free-memory',
      usedMemory: GB,
      memoryUsagePercent: 50,
      cpuCoreCount: 12,
      loadAverage1m: 1
    },
    processMemoryMetric: 'footprint',
    totalCpu: 100,
    totalMemory: 10 * GB,
    collectedAt: 1
  }
}

const LOCAL = snapshot(64, 3.9, 1.4, [
  wt('atlas', 'main', 31, 1.9, [['term-zsh', 3, 0.48]], [['claude', 28, 1.4]]),
  wt('atlas', 'fix/login-redirect', 15, 1.2, [['term-dev', 15, 1.2]]),
  wt('notes', 'main', 2, 0.41, [['term-notes', 2, 0.41]])
])
const BUILD_BOX = snapshot(128, 2.2, 5.1, [
  wt('api-gateway', 'feature/retry-queue', 121, 8.3, [['bb-test', 57, 3.2]], [['codex', 64, 5.1]]),
  wt('api-gateway', 'main', 67, 4.3, [['bb-main', 67, 4.3]]),
  wt('ml-pipeline', 'main', 40, 6.6, [['bb-train', 38, 6.1]])
])

function setup(kind: Kind): void {
  const servers =
    kind === 'local'
      ? []
      : [
          publicRuntimeEnvironment({ id: 'env-build-box', name: 'build-box', pairingRevision: 1 }),
          publicRuntimeEnvironment({ id: 'env-gpu-west', name: 'gpu-west', pairingRevision: 1 })
        ]
  const store = useAppStore.getState()
  store.setRuntimeEnvironments(servers)
  for (const server of servers) {
    store.applyRuntimeHostStatusSnapshot({
      environmentId: server.id,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'verified',
      transport: 'ready',
      status: createCompatibleRuntimeStatusResponse(server.id).result
    })
  }
  const showsServer = kind !== 'local' && kind !== 'following'
  useAppStore.setState({
    memorySnapshot: LOCAL,
    workspaceSessionReady: true,
    settings: { ...store.settings!, machineName: 'studio-mac' },
    usageMachine: showsServer ? toRuntimeExecutionHostId('env-build-box') : null
  })
  window.api.memory.getSnapshot = async () => LOCAL
  window.api.pty.listSessions = async () => []
  window.api.runtimeEnvironments.call = async ({ method, selector }) => {
    if (method === 'status.get') {
      return createCompatibleRuntimeStatusResponse(String(selector))
    }
    if (kind === 'unreachable') {
      throw new Error('Fixture server unreachable')
    }
    const result = kind === 'update' ? { app: BUILD_BOX.app, host: BUILD_BOX.host } : BUILD_BOX
    return { id: 'memory', ok: true, result, _meta: { runtimeId: String(selector) } }
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 300))

function machineState(kind: Kind) {
  return defineFixture({
    width: 448,
    setup: () => setup(kind),
    render: () => (
      <div className="flex h-[600px] items-end justify-end">
        <ResourceUsageStatusSegment />
      </div>
    ),
    interact: async (frame) => {
      frame.querySelector<HTMLButtonElement>('button[data-resource-manager-trigger]')?.click()
      await settle()
      const popover = document.querySelector<HTMLElement>('[data-slot="popover-content"]')
      if (popover) {
        popover.style.width = '416px'
        popover.style.maxHeight = '560px'
      }
      const tab = kind === 'serverPtys' ? 2 : 1
      popover
        ?.querySelector<HTMLElement>(`[role="tab"]:nth-child(${tab})`)
        ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      await settle()
      if (kind === 'following' || kind === 'pinned') {
        popover?.querySelector<HTMLElement>('[data-usage-machine-trigger]')?.click()
        await settle()
      }
    }
  })
}

export const localOnly = machineState('local')
export const pickerFollowing = machineState('following')
export const pickerPinned = machineState('pinned')
export const serverShown = machineState('server')
export const serverPtys = machineState('serverPtys')
export const serverUnreachable = machineState('unreachable')
export const serverNeedsUpdate = machineState('update')
