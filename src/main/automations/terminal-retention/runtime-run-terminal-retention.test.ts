import { expect, it } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AgentProcessVerdict } from '#shared/agent-status/process/agent-process-presence'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { createRuntimeRunTerminalRetention } from './runtime-run-terminal-retention'

const PROVIDER_SESSION = { key: 'session_id', id: '0bc9e9f8-192c-4bd4-beb8-8b745c59c8b0' } as const

/** A finished run in its own workspace, beside a terminal someone else opened there. */
async function finishedRunBesideAnotherTerminal({
  stopRunTerminal = () => true,
  providerSession = PROVIDER_SESSION,
  probePresence = () => null
}: {
  stopRunTerminal?: () => boolean
  providerSession?: typeof PROVIDER_SESSION | null
  probePresence?: (ptyId: string) => AgentProcessVerdict | null
} = {}) {
  const rows: AgentStatusIpcPayload[] = []
  const { runtime, store, terminals } = await setupTerminals(2, {
    getAgentProviderSessionRowsForPane: (paneKey) => rows.filter((row) => row.paneKey === paneKey),
    checkHookAgentPresence: async () => probePresence(ptyId)
  })
  const [runTerminal, other] = terminals
  const pane = parsePaneKey(runTerminal?.paneKey ?? '')
  if (!runTerminal?.ptyId || !runTerminal.paneKey || !other?.ptyId || !pane) {
    throw new Error('the fixture bound no terminals')
  }
  const { ptyId, paneKey } = runTerminal
  runtime.parts.graph.attachWindow(1)
  await runtime.parts.graph.syncWindowGraph(1, { tabs: [], leaves: [] })
  runtime.parts.records.terminalRunFacts.recordSpawnCommit({
    id: ptyId,
    incarnationId: 'run-incarnation'
  })
  rows.push({
    paneKey,
    worktreeId: WORKTREE_ID,
    agentType: 'codex',
    ...(providerSession ? { providerSession } : {}),
    prompt: '',
    state: 'done',
    receivedAt: 1,
    stateStartedAt: 1,
    connectionId: null
  })
  const live = new Set([ptyId, other.ptyId])
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () =>
      [...live].map((id) => ({ id, worktreeId: WORKTREE_ID, cwd: '', title: '' })),
    stopAndWait: async (id: string) => {
      if (!stopRunTerminal()) {
        return false
      }
      live.delete(id)
      rows.length = 0
      await runtime.parts.exits.onPtyExit(id, 0)
      return true
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention reads only these fields.
  const run = {
    id: 'run',
    automationId: 'automation',
    status: 'completed',
    workspaceId: WORKTREE_ID,
    terminalSessionId: pane.tabId,
    terminalPaneKey: paneKey,
    terminalPtyId: ptyId,
    error: null,
    createdAt: 1,
    startedAt: 1,
    dispatchedAt: 1
  } as AutomationRun
  const retention = createRuntimeRunTerminalRetention(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention calls only these service methods.
    {
      runInAutomationLane: (_id: string, operation: () => Promise<unknown>) => operation(),
      markDispatchResult: async (result: Partial<AutomationRun>) => Object.assign(run, result)
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention reads only these store methods.
    {
      listAutomationRuns: () => [run],
      getWorktreeMeta: () => ({ automationProvenance: { automationRunId: run.id } })
    } as never,
    runtime
  )
  const savedPane = () => ({
    binding:
      store.getWorkspaceSession().terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId],
    resume: store.getWorkspaceSession().sleepingAgentSessionsByPaneKey?.[paneKey]?.providerSession
  })
  return { runtime, retention, run, live, savedPane, ptyId, paneKey, otherPtyId: other.ptyId }
}

it('sleeps only a finished run beside another live terminal and keeps it resumable', async () => {
  const { retention, run, live, savedPane, ptyId, paneKey, otherPtyId } =
    await finishedRunBesideAnotherTerminal()

  expect(await retention.drain()).toBe(1)

  expect([...live]).toEqual([otherPtyId])
  expect(savedPane()).toEqual({ binding: ptyId, resume: PROVIDER_SESSION })
  expect(run).toMatchObject({ terminalPaneKey: paneKey, terminalPtyId: null, status: 'completed' })
})

it('keeps the run linked to its terminal when the stop fails, and releases it on a retry', async () => {
  let stops = false
  const { retention, run, savedPane, ptyId } = await finishedRunBesideAnotherTerminal({
    stopRunTerminal: () => stops
  })

  expect(await retention.drain()).toBe(0)
  expect(run.terminalPtyId).toBe(ptyId)
  expect(savedPane().resume).toBeUndefined()

  stops = true
  expect(await retention.drain()).toBe(1)
  expect(savedPane().resume).toEqual(PROVIDER_SESSION)
})

it('leaves a run with no conversation to resume running, without probing its process', async () => {
  let probes = 0
  const { retention, run, live, ptyId, otherPtyId } = await finishedRunBesideAnotherTerminal({
    providerSession: null,
    probePresence: () => {
      probes += 1
      return null
    }
  })

  expect(await retention.drain()).toBe(0)

  expect([...live]).toEqual([ptyId, otherPtyId])
  expect(run.terminalPtyId).toBe(ptyId)
  expect(probes).toBe(0)
})

it('leaves a run running when the probe finds its agent has exited', async () => {
  const { retention, run, live, ptyId, otherPtyId } = await finishedRunBesideAnotherTerminal({
    probePresence: () => 'exited'
  })

  expect(await retention.drain()).toBe(0)

  expect([...live]).toEqual([ptyId, otherPtyId])
  expect(run.terminalPtyId).toBe(ptyId)
})

it('leaves a run running when its user opens it while the sleep is prepared', async () => {
  let openByUser = (_ptyId: string): void => {}
  const { runtime, retention, run, live, savedPane, ptyId, otherPtyId } =
    await finishedRunBesideAnotherTerminal({
      probePresence: (id) => {
        openByUser(id)
        return null
      }
    })
  openByUser = (id) => runtime.parts.records.terminalRunFacts.recordUserOpen(id)

  expect(await retention.drain()).toBe(0)

  expect([...live]).toEqual([ptyId, otherPtyId])
  expect(run.terminalPtyId).toBe(ptyId)
  expect(savedPane().resume).toBeUndefined()
})

it('codes only synthesized exited-without-completion failures when draining an unfinished run at an idle shell', async () => {
  const { runtime, retention, run } = await finishedRunBesideAnotherTerminal()
  run.status = 'dispatched'
  run.error = null
  runtime.parts.agents.confirmTerminalShellAlone = async () => true
  runtime.parts.tabClose.closeTerminal = async () => ({
    handle: 'term',
    tabId: 'tab',
    ptyKilled: true
  })

  expect(await retention.drain()).toBe(1)
  expect(run).toMatchObject({
    status: 'dispatch_failed',
    error: 'The agent exited without reporting completion.',
    errorCode: 'agentExitedWithoutCompletion'
  })
})
