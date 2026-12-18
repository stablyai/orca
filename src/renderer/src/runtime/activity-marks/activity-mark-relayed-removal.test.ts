// A paired machine's own WSL host reaches this window only through it: once the machine is
// removed, nothing reads or sends that host's activity marks.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  AGENT_ACTIVITY_MARK_METHOD,
  AGENT_ACTIVITY_MARKS_METHOD
} from '../../../../shared/rpc-contract/agent-activity/agent-activity-marks-params'
import { seedHostActivityMarks, startActivityMarkHostSync } from './activity-mark-host-sync'
import {
  noteRemoteActivityMarksChanged,
  readHostActivityMarks,
  stopActivityMarkHostReads
} from './activity-mark-host-reads'

const rpc = vi.hoisted(() => vi.fn(async () => ({ epoch: 'host', revision: 0 })))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

afterEach(() => {
  stopActivityMarkHostReads()
  vi.useRealTimers()
  rpc.mockClear()
})

function setUp(host: string, removedMachine: string | null): void {
  useAppStore.setState({
    persistedUIReady: true,
    removedRuntimeEnvironmentIds: new Set(removedMachine ? [removedMachine] : [])
  })
  useAppStore.getState().setRuntimeEnvironmentStatus(host, connectedRuntimeStatus('runtime', 0))
}

const calls = (method: string): number =>
  rpc.mock.calls.filter((call: unknown[]) => call[1] === method).length

it.each([
  { removed: 'desk-pc', reads: 0 },
  { removed: null, reads: 1 }
])(
  'reads a relayed host’s marks only while its machine is paired (removed: $removed)',
  async ({ removed, reads }) => {
    vi.useFakeTimers()
    const host = `relayed-wsl:desk-pc:wsl%3AUbuntu-${reads}`
    setUp(host, removed)
    const stopSync = startActivityMarkHostSync(noteRemoteActivityMarksChanged)
    try {
      readHostActivityMarks(host)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls(AGENT_ACTIVITY_MARKS_METHOD)).toBe(reads)
    } finally {
      stopSync()
    }
  }
)

it.each([
  { removed: 'desk-pc', sends: 0 },
  { removed: null, sends: 1 }
])(
  'sends a relayed host marks only while its machine is paired (removed: $removed)',
  async ({ removed, sends }) => {
    vi.useFakeTimers()
    const host = `relayed-wsl:desk-pc:wsl%3ADebian-${sends}`
    setUp(host, removed)
    const stopSync = startActivityMarkHostSync(noteRemoteActivityMarksChanged)
    try {
      seedHostActivityMarks(host, { activityClearedAtByPaneKey: { 'tab:pane': 5 } })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(calls(AGENT_ACTIVITY_MARK_METHOD)).toBe(sends)
    } finally {
      stopSync()
    }
  }
)
