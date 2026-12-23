import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { agentHookRuntimeDeps } from '../../../../agent-hooks/runtime/agent-hook-runtime-deps'
import {
  buildBody,
  postHookEvent,
  RUNNING_SHELL
} from '../../../../agent-hooks/server/testing/server.test-fixtures'
import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import type { probeAgentProcessPresence } from '../../../../../shared/agent-status/process/agent-process-presence-probe'
import {
  AgentStatusObservedPaneIdentities,
  recordObservedAgentStatusPaneIdentity
} from '../../../terminal/identity/agent-status-observed-pane-identity'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))
vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const probe = vi.hoisted(() => vi.fn<typeof probeAgentProcessPresence>())
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: probe
}))

type AgentProcessNow = 'live' | 'exited' | 'stopped' | 'unverifiable'

const TURN_ENDED_OVER_SHELL = { hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] }
const TOOL_RUNNING = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }

let server: AgentHookServer

beforeEach(async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-hook-named-agent-'))
  temporaryDirectories.push(userDataPath)
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath })
  // The host's verdict on a sudo-wrapped agent: it runs on another pty than the pane's.
  server.setHookRootEvidenceReader(async () => ({ verdict: 'unknown' }))
})

afterEach(() => {
  server.stop()
  vi.clearAllTimers()
  vi.useRealTimers()
  probe.mockReset()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

// A Claude started by hand through sudo: the pane's foreground process never names it (#47058).
it.skipIf(process.platform === 'win32').each<{
  name: string
  delivered: boolean
  hook?: Record<string, unknown>
  foreground?: string
  agentNow?: AgentProcessNow
  observes?: boolean
  replacedPty?: boolean
}>([
  { name: 'idle over a background shell', delivered: true },
  { name: 'mid-turn', delivered: true, hook: TOOL_RUNNING },
  { name: 'exited to the shell', delivered: false, foreground: 'zsh', agentNow: 'exited' },
  {
    name: 'exited behind another program',
    delivered: false,
    foreground: 'vim',
    agentNow: 'exited'
  },
  {
    name: 'stopped behind another program',
    delivered: false,
    foreground: 'vim',
    agentNow: 'stopped'
  },
  { name: 'unreadable', delivered: false, agentNow: 'unverifiable' },
  { name: 'from the PTY this one replaced', delivered: false, replacedPty: true },
  { name: 'on a host that cannot read the foreground', delivered: false, observes: false }
])(
  'types mail for an agent only its hooks name: $name → $delivered',
  async ({ delivered, hook, foreground = 'sudo', agentNow = 'live', observes, replacedPty }) => {
    vi.useFakeTimers()
    probe.mockResolvedValue('live')
    const db = createDatabase('orca-hook-named-agent-')
    const identities = new AgentStatusObservedPaneIdentities()
    const deps = agentHookRuntimeDeps(server, identities, () => ({}))
    const { runtime } = await createRuntime(db, {
      launchAgent: null,
      agentHookDeps: {
        getPaneAgentIdentity: deps.getPaneAgentIdentity,
        getAgentStatusSnapshotForPane: deps.getAgentStatusSnapshotForPane,
        readObservedAgentStatusPaneIdentity: deps.readObservedAgentStatusPaneIdentity,
        checkHookAgentPresence: deps.checkHookAgentPresence
      }
    })
    server.subscribeEnrichedStatus((event) =>
      recordObservedAgentStatusPaneIdentity(identities, event, runtime)
    )
    const write = vi.fn(() => true)
    runtime.setPtyController({
      write,
      writeWithSettlement: settledWriteStub(write),
      kill: vi.fn(),
      getForegroundProcess: async () => foreground,
      supportsForegroundObservation: () => observes ?? true,
      inspectProcess: async (ptyId) => ({
        foregroundProcess: foreground,
        hasChildProcesses: true,
        foregroundObservation: {
          ptyId,
          ptyIncarnationId: runtime['ptysById'].get(ptyId)?.incarnationId ?? '',
          authorityGeneration: 'test',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: foreground === 'zsh' ? 'shell' : 'non-shell',
          processName: foreground
        }
      })
    })
    try {
      const agentProcess = JSON.stringify({ pid: 4001, platform: process.platform, startTime: 'b' })
      for (const payload of [
        { hook_event_name: 'SessionStart', source: 'startup' },
        { hook_event_name: 'UserPromptSubmit', prompt: 'Start the watcher' },
        hook ?? TURN_ENDED_OVER_SHELL
      ]) {
        const response = await postHookEvent(
          server,
          buildBody(
            { session_id: 'session-a', ...payload },
            { paneKey: PANE_KEY, tabId: TAB_ID, worktreeId: WORKTREE_ID, agentProcess }
          )
        )
        expect(response.status).toBe(204)
      }
      await runtime.listTerminals()
      if (replacedPty) {
        identities.record(PANE_KEY, {
          kind: 'observed',
          terminalHandle: TERMINAL_HANDLE,
          processIncarnation: `${PTY_ID}:replaced-incarnation`,
          dispatchId: null
        })
      }
      runtime.onPtyData(PTY_ID, '\x1b]0;\u2810 Watch the build\x07', 1)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()

      probe.mockImplementation(async (_process, _read, _platform, onSuspensionObserved) => {
        if (agentNow !== 'stopped') {
          return agentNow
        }
        onSuspensionObserved?.(true)
        return 'unverifiable'
      })
      const run = createBoundRun(db, 'Hook-named agent')
      const message = insertDirectRunMessage(db, run.id, 'Only the agent may read this')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(delivered ? 1 : 0)
      expect(db.getMessageById(message.id)?.delivered_at != null).toBe(delivered)
    } finally {
      db.close()
    }
  }
)
