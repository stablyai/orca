// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import { NativeChatStructuredSessionStatus } from './NativeChatStructuredSessionStatus'

const hoisted = vi.hoisted(() => {
  const workers: WorkerDockRowView[] = []
  return {
    workers,
    hostClockOffsetMs: 0,
    childRowHostClockOffsetMs: 0
  }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn(async () => ({})) }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => false
}))
vi.mock('@/runtime/rpc/targets/paired-host-client-capabilities', () => ({
  pairedHostClientCapabilities: () => ['orchestration.person-approvals.v1']
}))
vi.mock('../../worker-approvals/native-chat-worker-approval-feed', () => ({
  useNativeChatPinnedWorkerApprovals: () => []
}))
vi.mock('./use-structured-session-child-row-context', () => ({
  useStructuredSessionChildRowContext: () =>
    hoisted.childRowHostClockOffsetMs === 0
      ? undefined
      : {
          parentEvidenceFresh: true,
          transportObservation: 'live' as const,
          parentObservedAt: Date.now(),
          hostClockOffsetMs: hoisted.childRowHostClockOffsetMs
        }
}))
vi.mock('./dock/worker-dock-feed', () => ({
  useWorkerDockFeed: () => {
    const rows = hoisted.workers
    return {
      party: 'party-synthetic',
      available: true,
      rows: new Map(rows.map((row) => [row.id, row])),
      snapshot: { identities: rows },
      hostClockOffsetMs: hoisted.hostClockOffsetMs,
      loadWindow: async () => {},
      readLosses: () => 0
    }
  }
}))

const REMOTE: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-paired-synthetic' }

const worker: WorkerDockRowView = {
  id: 'home/source/worker/attempt-1',
  dispatchId: 'attempt-1',
  source: 'source',
  kind: 'worker',
  name: 'Verifier',
  title: 'Review journal',
  model: null,
  state: 'running',
  changedAt: null,
  startedAt: null,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: true,
  ownerActionsAvailable: true
}

const commandTasks: StructuredSessionBackgroundTasksView = {
  show: true,
  isMonitoring: true,
  tasks: [{ id: 'shell-7', kind: 'command', description: 'Run the build', state: 'working' }],
  settledTasks: [],
  supportsStop: true,
  offersStopAll: false,
  incomplete: false
}

function renderStrip(target: RuntimeClientTarget) {
  render(
    <TooltipProvider>
      <NativeChatStructuredSessionStatus
        sessionId="session-synthetic"
        target={target}
        paneKey="pane-synthetic"
        isVisible
        backgroundTasks={commandTasks}
        stop={{ stoppingTaskIds: new Set(), stoppingAll: false, onStop: vi.fn() }}
      />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { expanded: false }))
}

beforeEach(() => {
  hoisted.workers = []
  hoisted.hostClockOffsetMs = 0
  hoisted.childRowHostClockOffsetMs = 0
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('uses feed hostClockOffsetMs for worker ages and never falls back to childRowContext idle offset', () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const hostNow = Date.parse('2026-12-24T11:53:10Z')
  const dispatchCreatedAt = Date.parse('2026-12-24T11:43:50Z') // 9m 20s dispatch lifetime
  const turnStartedAt = Date.parse('2026-12-24T11:48:09Z') // 5m 1s current turn on host
  vi.useFakeTimers({ now: hostNow, toFake: ['Date'] })
  // Legacy host omits hostNow (feed offset 0) while a 15m-idle mirrored parent reports +900s childRowContext offset.
  hoisted.hostClockOffsetMs = 0
  hoisted.childRowHostClockOffsetMs = 900_000
  hoisted.workers = [{ ...worker, startedAt: dispatchCreatedAt, changedAt: turnStartedAt }]
  renderStrip(REMOTE)
  // Running orchestration worker anchors on current turn (changedAt), not dispatch creation (startedAt).
  expect(screen.getByText('5m 1s')).toBeInTheDocument()

  cleanup()
  // Paired host sending hostNow with client 2m ahead (+120s offset): still displays 5m 1s, not 7m 1s.
  vi.setSystemTime(hostNow + 120_000)
  hoisted.hostClockOffsetMs = 120_000
  hoisted.childRowHostClockOffsetMs = 900_000
  renderStrip(REMOTE)
  expect(screen.getByText('5m 1s')).toBeInTheDocument()

  cleanup()
  // Non-running worker also compensates relative time for paired-host skew.
  hoisted.workers = [
    { ...worker, state: 'idle', startedAt: dispatchCreatedAt, changedAt: turnStartedAt }
  ]
  renderStrip(REMOTE)
  expect(screen.getByText('5 minutes ago')).toBeInTheDocument()
})
