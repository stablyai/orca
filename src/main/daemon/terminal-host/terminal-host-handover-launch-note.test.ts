import net from 'node:net'
import { expect, it, vi } from 'vitest'
import type {
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { createPtyRecord } from '../../runtime/agent-senders/agent-sender-associations-test-fixture'
import { recordFreshLaunch } from '../../runtime/terminal/launch/launch-evidence'
import { DaemonLaunchNotes } from '../../runtime/terminal/lifecycle/daemon-launch-note'
import {
  applyWorktreeSleepResumeRecords,
  captureWorktreeSleepResumeRecords
} from '../../runtime/terminal/stop/worktree-sleep-resume-records'
import type { DaemonLaunchNoteChange } from '../protocol/daemon-launch-note-protocol'
import { getDaemonSessionResultMetadata } from '../protocol/daemon-create-or-attach-result'
import type { Session } from '../sessions/session'
import { exportSessionHandoverRecord } from '../sessions/session-exit-teardown'
import type { HandoverSessionRecord } from '../sessions/session-handover-state'
import { SessionLaunchNote } from '../sessions/session-launch-note'
import { SessionOutputPlane } from '../sessions/session-output-plane'
import type { RustPtySubprocessMeta, SubprocessHandle } from '../sessions/session-subprocess-handle'
import type { TerminalHostHandoverAccess } from './terminal-host-handover'
import { adoptHandoverSessionRecord, isValidHandoverRecord } from './terminal-host-handover-bundle'

const rustPtyMetaFixture: RustPtySubprocessMeta = {
  ptyId: 1,
  pid: 2,
  hasJob: false,
  usesSystemConpty: false,
  shellPath: '/bin/sh',
  shellCwd: '/',
  reportsChildExitStatus: true,
  startupCommandDeliveredInShellArgs: false,
  getUtf8Carry: () => Buffer.alloc(0),
  getForegroundProcessGroup: () => 1,
  detachLocally: () => {}
}

function createFakeSubprocessHandle(): SubprocessHandle {
  return {
    rustPtyMeta: rustPtyMetaFixture,
    pid: 2,
    getForegroundProcess: () => null,
    write: () => {},
    resize: () => {},
    kill: () => {},
    forceKill: () => {},
    terminateOwnedTree: () => 'unavailable',
    signal: () => {},
    onData: () => {},
    onExit: () => {},
    detachWithoutKilling: () => {},
    dispose: () => {}
  }
}

vi.mock('../pty-subprocess/subprocess-handle', () => ({
  createDaemonPtySubprocessHandle: () => createFakeSubprocessHandle()
}))

const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
const worktreeId = 'wt-a'
const sessionA: SleepingAgentSessionRecord['providerSession'] = {
  key: 'session_id',
  id: 'aaaaaaaa-1111-4111-8111-111111111111'
}
const sessionB: SleepingAgentSessionRecord['providerSession'] = {
  key: 'session_id',
  id: 'bbbbbbbb-2222-4222-8222-222222222222'
}
const settingsA: SleepingAgentLaunchConfig = {
  agentArgs: '--model gpt-5.3-codex',
  agentEnv: { OWN: '1' }
}

function createHandoverAccess(sessions: Map<string, Session>): TerminalHostHandoverAccess {
  return {
    sessions,
    pendingCreations: new Map(),
    getKilledTombstoneIds: () => [],
    addKilledTombstone: () => {},
    onAdoptedSessionExit: () => {}
  }
}

function createDetachedRustClient(): RustPtyHostClient {
  return new RustPtyHostClient(
    {
      kind: 'detached',
      socket: new net.Socket(),
      endpoint: { socketPath: 's', tokenPath: 't', pidPath: 'p' }
    },
    () => {}
  )
}

function workspaceWithSavedA(agent: 'codex' | 'claude'): WorkspaceSessionState {
  const saved: SleepingAgentSessionRecord = {
    paneKey,
    tabId: 'tab-a',
    worktreeId,
    agent,
    providerSession: sessionA,
    prompt: 'first',
    state: 'working',
    capturedAt: 1,
    updatedAt: 1,
    origin: 'live',
    launchConfig: settingsA
  }
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: 'tab-a',
          ptyId: null,
          worktreeId,
          title: 'Agent',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    },
    sleepingAgentSessionsByPaneKey: { [paneKey]: saved }
  }
}

async function exportFixtureRecord(
  agent: 'codex' | 'claude',
  note: SessionLaunchNote
): Promise<HandoverSessionRecord> {
  const plane = new SessionOutputPlane({
    cols: 80,
    rows: 24,
    scrollback: 100,
    idleSuspendMs: null
  })
  try {
    const exported = await exportSessionHandoverRecord(
      {
        isAlive: true,
        isTerminating: false,
        shellState: 'ready',
        sessionId: 'p',
        incarnationId: 'i1',
        terminalHandle: null,
        launchAgent: agent,
        launchNote: note,
        wslDistro: null
      },
      rustPtyMetaFixture,
      false,
      plane
    )
    if (!exported) {
      throw new Error('Expected exported handover record')
    }
    return exported
  } finally {
    plane.disposeEmulator()
  }
}

function adoptRecord(record: HandoverSessionRecord): Session {
  const sessions = new Map<string, Session>()
  const rustClient = createDetachedRustClient()
  const outcome = adoptHandoverSessionRecord({
    record,
    access: createHandoverAccess(sessions),
    rustClient,
    liveById: new Map([
      [
        1,
        {
          ptyId: 1,
          pid: 2,
          cols: 80,
          rows: 24,
          isAlive: true,
          fgPgid: 1,
          hasJob: false,
          usesSystemConpty: false
        }
      ]
    ]),
    exitedById: new Map(),
    scrollback: 100
  })
  expect(outcome).toBe('adopted')
  const adopted = sessions.get('p')
  if (!adopted) {
    throw new Error('Expected adopted session')
  }
  return adopted
}

it('round-trips omitted, null, armed, and invalid launch notes through handover adoption, metadata, foreground resolution, and sleep', async () => {
  for (const agent of ['codex', 'claude'] as const) {
    for (const kind of ['legacy', 'armed', 'retired', 'invalid', 'shell', 'fallback'] as const) {
      const note = new SessionLaunchNote()
      if (kind !== 'retired') {
        note.change({ arm: { launchToken: 'A', launchConfig: settingsA } })
      }
      const exported = await exportFixtureRecord(agent, note)
      expect(isValidHandoverRecord(exported)).toBe(true)
      const wire: Record<string, unknown> = JSON.parse(JSON.stringify(exported))
      if (kind === 'legacy') {
        delete wire.launchNote
      } else if (kind === 'invalid') {
        wire.launchNote = { launchToken: '', launchConfig: settingsA }
      } else if (kind === 'fallback') {
        wire.output = null
      }
      if (!isValidHandoverRecord(wire)) {
        throw new Error('Expected valid handover record')
      }

      const adopted = adoptRecord(wire)
      const meta = getDaemonSessionResultMetadata(adopted)
      adopted.detachForHandover()

      if (kind === 'legacy' || kind === 'invalid') {
        expect('launchNote' in meta).toBe(false)
      } else if (kind === 'retired') {
        expect(meta.launchNote).toBeNull()
      } else {
        expect(meta.launchNote).toEqual({ launchToken: 'A', launchConfig: settingsA })
      }

      const pty = createPtyRecord('p', worktreeId, 'i1')
      pty.launchAgent = agent
      const retiredNotes: DaemonLaunchNoteChange[] = []
      const notes = new DaemonLaunchNotes({
        getPty: () => pty,
        getPtyController: () => ({
          setLaunchNote: (_id, change) => {
            retiredNotes.push(change)
          }
        }),
        getLeavesForPty: () => [],
        watchLaunchComposer: () => {},
        readLaunchedAgentForeground: async () => (kind === 'shell' ? 'shell' : 'agent'),
        retireLaunchlessAgent: () => {}
      })
      notes.recordReattached(pty, 'i1', meta.launchNote, agent)
      await Promise.resolve()
      await Promise.resolve()

      const expectedEvidence =
        kind === 'retired' || kind === 'shell'
          ? 'gone'
          : kind === 'armed' || kind === 'fallback'
            ? 'held'
            : 'unknown'
      expect(pty.launchEvidence?.kind).toBe(expectedEvidence)
      if (kind === 'shell') {
        expect(retiredNotes).toEqual([{ retire: 'A' }])
      }

      const ws = workspaceWithSavedA(agent)
      const saved = ws.sleepingAgentSessionsByPaneKey?.[paneKey]
      const liveRow: AgentStatusIpcPayload = {
        paneKey,
        worktreeId,
        agentType: agent,
        providerSession: sessionA,
        state: 'working',
        prompt: 'first',
        receivedAt: 9,
        stateStartedAt: 9,
        connectionId: null
      }
      const capture = await captureWorktreeSleepResumeRecords({
        worktreeId,
        paneKeysByPtyId: new Map([['p', [paneKey]]]),
        launchByPtyId: new Map([['p', pty]]),
        readRowsForPane: () => [liveRow],
        readSavedRecord: async () => saved,
        capturedAt: 10,
        checkAgentPresence: null
      })
      const slept = applyWorktreeSleepResumeRecords(ws, capture, ['p'])
        ?.sleepingAgentSessionsByPaneKey?.[paneKey]
      expect(slept?.providerSession).toEqual(sessionA)
      expect(slept?.launchConfig).toEqual(
        kind === 'retired' || kind === 'shell' ? undefined : settingsA
      )

      // Another provider session must not inherit A's saved settings on unknown or held evidence.
      if (kind === 'legacy' || kind === 'armed') {
        const otherCapture = await captureWorktreeSleepResumeRecords({
          worktreeId,
          paneKeysByPtyId: new Map([['p', [paneKey]]]),
          launchByPtyId: new Map([['p', pty]]),
          readRowsForPane: () => [{ ...liveRow, providerSession: sessionB }],
          readSavedRecord: async () => saved,
          capturedAt: 11,
          checkAgentPresence: null
        })
        const sleptOther = applyWorktreeSleepResumeRecords(ws, otherCapture, ['p'])
          ?.sleepingAgentSessionsByPaneKey?.[paneKey]
        expect(sleptOther?.providerSession).toEqual(sessionB)
        expect(sleptOther?.launchConfig).toBeUndefined()
      }
    }
  }
})

it('preserves omitted, null, and armed notes across legacy -> new -> new handovers and fences delayed foreground reads after replacement', async () => {
  // Legacy -> new -> new keeps omitted launchNote absent across chained handovers.
  const seeded = new SessionLaunchNote()
  seeded.change({ arm: { launchToken: 'A', launchConfig: settingsA } })
  const firstExport = await exportFixtureRecord('codex', seeded)
  const legacyWire: Record<string, unknown> = JSON.parse(JSON.stringify(firstExport))
  delete legacyWire.launchNote
  if (!isValidHandoverRecord(legacyWire)) {
    throw new Error('Expected valid legacy record')
  }

  const daemon1 = adoptRecord(legacyWire)
  expect(daemon1.launchNote.current).toBeUndefined()
  const secondExport = await daemon1.exportHandoverRecord()
  daemon1.detachForHandover()
  if (!secondExport) {
    throw new Error('Expected chained handover export')
  }
  expect('launchNote' in secondExport).toBe(false)

  const daemon2 = adoptRecord(JSON.parse(JSON.stringify(secondExport)))
  const meta2 = getDaemonSessionResultMetadata(daemon2)
  daemon2.detachForHandover()
  expect('launchNote' in meta2).toBe(false)

  // Explicit null and armed notes also survive two consecutive handovers.
  for (const armed of [false, true]) {
    const note = new SessionLaunchNote()
    if (armed) {
      note.change({ arm: { launchToken: 'A', launchConfig: settingsA } })
    }
    const hop1Record = await exportFixtureRecord('codex', note)
    const hop1 = adoptRecord(JSON.parse(JSON.stringify(hop1Record)))
    const hop2Record = await hop1.exportHandoverRecord()
    hop1.detachForHandover()
    if (!hop2Record) {
      throw new Error('Expected second hop record')
    }
    const hop2 = adoptRecord(JSON.parse(JSON.stringify(hop2Record)))
    const hop2Meta = getDaemonSessionResultMetadata(hop2)
    hop2.detachForHandover()
    expect(hop2Meta.launchNote).toEqual(
      armed ? { launchToken: 'A', launchConfig: settingsA } : null
    )
  }

  // Delayed foreground read must not overwrite a replacement process's fresh launch.
  const pty = createPtyRecord('p', worktreeId, 'i1')
  pty.launchAgent = 'codex'
  const deferred = Promise.withResolvers<'agent' | 'shell' | 'unknown'>()
  const notes = new DaemonLaunchNotes({
    getPty: () => pty,
    getPtyController: () => null,
    getLeavesForPty: () => [],
    watchLaunchComposer: () => {},
    readLaunchedAgentForeground: () => deferred.promise,
    retireLaunchlessAgent: () => {}
  })
  notes.recordReattached(pty, 'i1', { launchToken: 'A', launchConfig: settingsA }, 'codex')
  Object.assign(pty, { incarnationId: 'i2' })
  const replacementConfig: SleepingAgentLaunchConfig = { agentArgs: '--next', agentEnv: { B: '1' } }
  recordFreshLaunch(pty, { agent: 'codex', token: 'B', config: replacementConfig })
  deferred.resolve('agent')
  await Promise.resolve()
  await Promise.resolve()
  expect(pty.launchEvidence).toMatchObject({
    kind: 'held',
    incarnationId: 'i2',
    token: 'B',
    config: replacementConfig
  })
})
