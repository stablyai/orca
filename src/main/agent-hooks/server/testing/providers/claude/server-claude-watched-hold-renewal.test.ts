import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindAgentAwakeToHookStatus } from '../../../../../power/agent-awake-hook-status-binding'
import { AgentAwakeStatusLease } from '../../../../../power/agent-awake-status-lease'
import { WslHostAgentAwake } from '../../../../../power/wsl-host-agent-awake'
import { collectRuntimeWorktreePtyAgentSources } from '../../../../../runtime/workspaces/process-listing/runtime-worktree-pty-agent-sources'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const MINUTE = 60_000
const SESSION = '00000000-0000-4000-8000-000000000000'
let server: AgentHookServer
let dir: string

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  dir = mkdtempSync(join(tmpdir(), 'orca-claude-watched-hold-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: dir })
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it('renews a hold on an endless shell without holding off sleep or counting as activity', async () => {
  const lease = new AgentAwakeStatusLease(Date.now, () => {})
  const unbind = bindAgentAwakeToHookStatus(server, {
    updateStatus: (_paneKey, status) => void (status && lease.renew(status)),
    observeStatusFreshness: (status) => void lease.renew(status)
  })
  const transcriptPath = join(dir, `${SESSION}.jsonl`)
  writeFileSync(transcriptPath, '')
  const hook = (hookEventName: string, payload: Record<string, unknown>) =>
    postHookEvent(
      server,
      buildBody(
        { session_id: SESSION, transcript_path: transcriptPath, ...payload },
        { hookEventName }
      )
    )
  const row = () => server.getStatusSnapshotForPane(PANE)[0]!
  const evidenceAt = () => row().evidenceObservedAt ?? row().receivedAt
  await hook('UserPromptSubmit', { prompt: 'serve it' })
  await hook('Stop', {
    background_tasks: [{ id: 'b1', type: 'shell', status: 'running', command: 'pnpm dev' }]
  })
  vi.advanceTimersByTime(MINUTE)
  await vi.waitFor(() => expect(row().mainAgent?.shellEndWatched).toBe(true))
  expect(lease.countEligible()).toBe(1)

  let sendFrame = (_frame: unknown): void => {}
  const wslReceipts: number[] = []
  const wslAwake = new WslHostAgentAwake({
    listHosts: () => [{ environmentId: 'wsl', state: 'ready' }],
    onHostsChanged: () => () => {},
    openStream: async (_environmentId, { onFrame }) => {
      sendFrame = onFrame
      return { close: () => {} }
    },
    report: (_environmentId, statuses) =>
      wslReceipts.push(...statuses.map(({ receivedAt }) => receivedAt)),
    now: Date.now
  })
  const sendRow = () =>
    sendFrame({
      type: 'updated',
      worktree: 'wt-1',
      tabs: [{ type: 'terminal', id: 'tab-1', agentStatus: row() }]
    })
  sendFrame({ type: 'snapshots', snapshots: [] })
  sendRow()
  expect(wslReceipts).toHaveLength(1)

  const heldSince = row().receivedAt
  const replays: boolean[] = []
  let transitions = 0
  server.setListener(({ isReplay }) => void replays.push(isReplay === true))
  replays.length = 0 // The listener first gets the rows already held.
  server.subscribeEnrichedStatus(() => void transitions++)
  for (let quarter = 0; quarter < 9; quarter++) {
    const before = evidenceAt()
    vi.advanceTimersByTime(15 * MINUTE)
    await vi.waitFor(() => expect(evidenceAt()).toBeGreaterThan(before))
    sendRow()
  }

  expect(row()).toMatchObject({ workingMode: 'monitoring', receivedAt: heldSince })
  const [listed] = collectRuntimeWorktreePtyAgentSources({
    hookSnapshots: server.getStatusSnapshotForPane(PANE),
    mirroredWorktreeIdByTabId: new Map(),
    connectedPtyEvidence: {
      tabIds: new Set(),
      paneKeys: new Set([PANE]),
      ptyIdByTerminalHandle: new Map(),
      terminalHandleByPaneKey: new Map()
    },
    screenMayHoldDialog: () => false
  })
  expect(listed).toMatchObject({ updatedAt: heldSince, evidenceObservedAt: evidenceAt() })
  expect(replays).toEqual(Array(9).fill(true))
  expect(transitions).toBe(0)
  expect(lease.countEligible()).toBe(0)
  expect(wslReceipts).toHaveLength(1)
  wslAwake.dispose()
  unbind()
  lease.dispose()
})
