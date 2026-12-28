import { expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'
import { SessionLaunchNote } from '../../../daemon/sessions/session-launch-note'
import type { PtyRuntimeControllerDeps } from '../../../ipc/pty/runtime/controller-deps'
import { attachPtyFromRuntimeController } from '../../../ipc/pty/runtime/operations'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { bindPaneFirst, registerBoundPty, storeOf } from '../layout/bind-first-pane.test-fixture'
import {
  hookStatusResumeCommand,
  resumeStatusFromHookRow,
  type PaneLaunchConfigOf
} from './hook-status-resume-records'

const leafId = '22222222-2222-4222-8222-222222222222'
const paneKey = `tab-a:${leafId}`
const fullAccess = { agentArgs: '--dangerously-skip-permissions', agentEnv: {} }
const session = {
  ...getDefaultWorkspaceSession(),
  tabsByWorktree: {
    'wt-a': [
      {
        id: 'tab-a',
        ptyId: null,
        worktreeId: 'wt-a',
        title: 'Claude',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }
    ]
  },
  sleepingAgentSessionsByPaneKey: {
    [paneKey]: {
      paneKey,
      tabId: 'tab-a',
      worktreeId: 'wt-a',
      agent: 'claude' as const,
      providerSession: { key: 'session_id' as const, id: 'session-a' },
      prompt: '',
      state: 'done' as const,
      capturedAt: 1,
      updatedAt: 1,
      origin: 'live' as const,
      launchConfig: fullAccess
    }
  }
}

function commandFor(
  row: Partial<AgentStatusIpcPayload>,
  launchConfigOf: PaneLaunchConfigOf = () => undefined
) {
  const status = resumeStatusFromHookRow(
    {
      paneKey,
      agentType: 'claude',
      state: 'done',
      prompt: '',
      connectionId: null,
      receivedAt: 2,
      stateStartedAt: 2,
      ...row
    },
    undefined
  )
  return hookStatusResumeCommand({
    status: status!,
    session,
    worktreeId: 'wt-a',
    launchConfigOf
  })
}

/** The options a status of the saved session keeps while the reattached launch is being checked. */
function reattachedDuringCheck(handoverPgid?: number) {
  const { runtime } = setupLayoutOwnerRuntime()
  const retired = new Promise<unknown>((resolve) => {
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      setLaunchNote: (_ptyId, change) => resolve(change),
      supportsForegroundObservation: () => true,
      inspectProcess: async (ptyId) => ({
        foregroundProcess: 'claude',
        hasChildProcesses: true,
        foregroundObservation: {
          ptyId,
          ptyIncarnationId: 'incarnation-a',
          authorityGeneration: 'test',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: 'non-shell',
          processName: 'claude',
          foregroundPgid: 33
        }
      })
    })
  })
  const incarnationId = 'incarnation-a'
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: 'tab-a',
    leafId,
    incarnationId,
    providerReattachLaunchIdentity: { incarnationId, launchAgent: 'claude' },
    reattach: { launchNote: { launchToken: 'token', launchConfig: fullAccess, handoverPgid } }
  })
  const command = commandFor(
    { state: 'working', providerSession: { key: 'session_id', id: 'session-a' } },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  return { command, retired }
}

it('drops full access from a status that beats a failed check after an update', async () => {
  const { command, retired } = reattachedDuringCheck(22)
  expect(command).toMatchObject({ type: 'sleep', records: [{ paneKey }] })
  expect(command).not.toHaveProperty('records.0.launchConfig')
  expect(await retired).toEqual({ retire: 'token' })
})

it('keeps the saved options while an ordinary reattach is checked', () => {
  expect(reattachedDuringCheck().command).toMatchObject({ records: [{ launchConfig: fullAccess }] })
})

it("keeps the pane's record through a sessionless done", () => {
  expect(commandFor({})).toBeNull()
})

it("clears the pane's record at a sessionless session boundary", () => {
  expect(commandFor({ sessionBoundary: true })?.type).toBe('wake')
})

it('keeps a live report naming another launch off the held launch settings', () => {
  const { runtime } = setupLayoutOwnerRuntime()
  const savedSettings = { agentArgs: '--model sonnet', agentEnv: {} }
  const heldSettings = { agentArgs: '--model opus', agentEnv: {} }
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: 'tab-a',
    leafId,
    incarnationId: 'incarnation-b',
    agentLaunchAuthority: {
      launchToken: 'launch-b',
      launchAgent: 'claude',
      launchConfig: heldSettings
    }
  })
  const store = storeOf(runtime)!
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...store.getWorkspaceSession('local'),
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          ...session.sleepingAgentSessionsByPaneKey[paneKey],
          worktreeId: WORKTREE_ID,
          launchConfig: savedSettings
        }
      }
    },
    'local'
  )

  const withSaved = commandFor(
    {
      state: 'working',
      launchToken: 'launch-a',
      providerSession: { key: 'session_id', id: 'session-a' }
    },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  expect(withSaved).toMatchObject({ records: [{ launchConfig: savedSettings }] })

  const withoutSaved = commandFor(
    {
      state: 'working',
      launchToken: 'launch-a',
      providerSession: { key: 'session_id', id: 'session-other' }
    },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  expect(withoutSaved).toMatchObject({ type: 'sleep', records: [{ paneKey }] })
  expect(withoutSaved).not.toHaveProperty('records.0.launchConfig')
})

const earlierSettings = { agentArgs: '--model opus', agentEnv: {} }
const earlierSession = {
  ...session,
  sleepingAgentSessionsByPaneKey: {
    [paneKey]: {
      ...session.sleepingAgentSessionsByPaneKey[paneKey],
      launchConfig: earlierSettings
    }
  }
}

function commandForEarlier(
  row: Partial<AgentStatusIpcPayload>,
  launchConfigOf: PaneLaunchConfigOf = () => undefined
) {
  const status = resumeStatusFromHookRow(
    {
      paneKey,
      agentType: 'claude',
      state: 'done',
      prompt: '',
      connectionId: null,
      receivedAt: 2,
      stateStartedAt: 2,
      ...row
    },
    undefined
  )
  return hookStatusResumeCommand({
    status: status!,
    session: earlierSession,
    worktreeId: 'wt-a',
    launchConfigOf
  })
}

async function attachUnopenedTerminal(args: {
  foreground: 'shell' | 'agent'
  launchNote: DaemonLaunchNote
}) {
  const { runtime } = setupLayoutOwnerRuntime()
  const incarnationId = 'incarnation-a'
  const daemonNote = new SessionLaunchNote()
  daemonNote.change({ arm: args.launchNote })
  const inspectProcess = vi.fn(async (ptyId: string) => ({
    foregroundProcess: args.foreground === 'shell' ? 'zsh' : 'claude',
    hasChildProcesses: args.foreground !== 'shell',
    foregroundObservation: {
      ptyId,
      ptyIncarnationId: incarnationId,
      authorityGeneration: 'test',
      observationEpoch: 1,
      capturedAgeMs: 0,
      verdict: 'observed' as const,
      source: 'pty-master' as const,
      foregroundKind: args.foreground === 'shell' ? ('shell' as const) : ('non-shell' as const),
      processName: args.foreground === 'shell' ? 'zsh' : 'claude',
      foregroundPgid: 33
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPtyFromRuntimeController reads provider.attach on the local daemon provider.
  const provider = {
    attach: async (id: string) => ({
      id,
      isReattach: true,
      incarnationId,
      launchAgent: 'claude' as const,
      launchNote: daemonNote.current
    })
  } as unknown as IPtyProvider
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    setLaunchNote: (_ptyId, change) => daemonNote.change(change),
    supportsForegroundObservation: () => true,
    inspectProcess
  })
  bindPaneFirst(runtime, {
    worktreeId: WORKTREE_ID,
    tabId: 'tab-a',
    leafId,
    ptyId: 'pty-a',
    incarnationId
  })
  runtime.parts.registry.recordPtyWorktree('pty-a', WORKTREE_ID, {
    connected: true,
    incarnationId,
    tabId: 'tab-a',
    paneKey
  })
  const previousProvider = getLocalPtyProvider()
  setLocalPtyProvider(provider)
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only runtime is read by attachPtyFromRuntimeController in this attach path.
    const attached = await attachPtyFromRuntimeController(
      { runtime } as unknown as PtyRuntimeControllerDeps,
      'pty-a'
    )
    expect(attached).toBe(true)
  } finally {
    setLocalPtyProvider(previousProvider)
  }
  return { runtime, daemonNote, inspectProcess, incarnationId }
}

it('drops settings of an earlier start when an unopened terminal reconnects with the shell in front', async () => {
  const { runtime, daemonNote } = await attachUnopenedTerminal({
    foreground: 'shell',
    launchNote: { launchToken: 'launch-a', launchConfig: earlierSettings }
  })
  await vi.waitFor(() => expect(daemonNote.current).toBeNull())
  const command = commandForEarlier(
    { state: 'working', providerSession: { key: 'session_id', id: 'session-a' } },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  expect(command).toMatchObject({ type: 'sleep', records: [{ paneKey }] })
  expect(command).not.toHaveProperty('records.0.launchConfig')
})

it('keeps settings of an earlier start when an unopened terminal reconnects while its agent still runs', async () => {
  const { runtime, daemonNote, inspectProcess } = await attachUnopenedTerminal({
    foreground: 'agent',
    launchNote: { launchToken: 'launch-a', launchConfig: earlierSettings }
  })
  await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(1))
  await Promise.resolve()
  expect(daemonNote.current?.launchToken).toBe('launch-a')
  expect(runtime.parts.records.ptysById.get('pty-a')?.launchAgent).toBeNull()
  const command = commandForEarlier(
    { state: 'working', providerSession: { key: 'session_id', id: 'session-a' } },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  expect(command).toMatchObject({ records: [{ launchConfig: earlierSettings }] })
})

it('leaves a handed-over unopened terminal alone until its pane opens', async () => {
  const { runtime, daemonNote, inspectProcess } = await attachUnopenedTerminal({
    foreground: 'shell',
    launchNote: { launchToken: 'launch-a', launchConfig: earlierSettings, handoverPgid: 22 }
  })
  await Promise.resolve()
  expect(inspectProcess).not.toHaveBeenCalled()
  expect(daemonNote.current?.launchToken).toBe('launch-a')
  const command = commandForEarlier(
    { state: 'working', providerSession: { key: 'session_id', id: 'session-a' } },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  expect(command).toMatchObject({ records: [{ launchConfig: earlierSettings }] })
})

it('retires an unopened terminal note on a finish mark so a second restart drops settings of an earlier start', async () => {
  const { runtime, daemonNote, inspectProcess, incarnationId } = await attachUnopenedTerminal({
    foreground: 'agent',
    launchNote: { launchToken: 'launch-a', launchConfig: earlierSettings }
  })
  await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(1))
  await Promise.resolve()
  expect(daemonNote.current?.launchToken).toBe('launch-a')

  runtime.parts.ingestion.onPtyData('pty-a', '\x1b]133;D;0\x07', 1)
  expect(daemonNote.current).toBeNull()

  const { runtime: afterSecondRestart } = setupLayoutOwnerRuntime()
  afterSecondRestart.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    supportsForegroundObservation: () => true,
    inspectProcess
  })
  registerBoundPty(afterSecondRestart, 'pty-a', WORKTREE_ID, null, {
    tabId: 'tab-a',
    leafId,
    incarnationId,
    providerReattachLaunchIdentity: { incarnationId, launchAgent: 'claude' },
    reattach: { launchNote: daemonNote.current }
  })
  const command = commandForEarlier(
    { state: 'working', providerSession: { key: 'session_id', id: 'session-a' } },
    afterSecondRestart.parts.launches.getLaunchStatementForPaneKey
  )
  expect(command).toMatchObject({ type: 'sleep', records: [{ paneKey }] })
  expect(command).not.toHaveProperty('records.0.launchConfig')
})
