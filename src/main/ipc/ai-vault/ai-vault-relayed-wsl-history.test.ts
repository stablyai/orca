// Agent Session History for a WSL host relayed through a paired Windows machine failed with
// "Unknown environment: relayed-wsl:…": the list resolved the host's relayed id against this
// client's own store, which only holds the paired machine. Only that machine's relay reaches the
// host, naming it in `executionHost`; the host's rows pin the machine's pairing. An automatic
// refresh goes as a poll, which the machine never lets wake the host, whatever this client cached.
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  AiVaultListArgs,
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultPrepareSessionResumeRequest } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { RELAYED_WSL_WAKE_BUDGET_MS } from '../../../shared/remote-runtime/relay/relayed-wsl-wake-budget'
import type { RuntimeAiVaultScanOptions } from '../../ai-vault/runtime-hosts/ai-vault-runtime-scan'

const { snapshots, relayed, resolved } = vi.hoisted(() => ({
  snapshots: new Map<string, unknown>(),
  relayed: new Array<{
    method: string
    params: unknown
    envelope: unknown
    timeoutMs: number
    send: { idlePassive?: boolean; responseTimeoutMs?: number }
  }>(),
  resolved: new Array<string>()
}))

vi.mock('electron', () => ({ app: { getPath: () => '/data' } }))
vi.mock('../runtime-environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
}))
vi.mock('../runtime-environments/connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: () => {}
}))
vi.mock('../runtime-environments/relayed-wsl/relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      params: unknown,
      timeoutMs: number,
      envelope: unknown,
      _signal: AbortSignal | undefined,
      send: { idlePassive?: boolean; responseTimeoutMs?: number }
    ) => {
      relayed.push({ method, params, envelope, timeoutMs, send })
      const meta = { runtimeId: 'wsl-runtime' }
      if (method === 'aiVault.listSessions') {
        return {
          id: 'r',
          ok: true,
          result: { sessions: [session()], issues: [], scannedAt: '2026-12-14T00:00:00.000Z' },
          _meta: meta
        }
      }
      if (method === 'aiVault.prepareSessionResume') {
        return { id: 'r', ok: true, result: { useRealCodexHome: true }, _meta: meta }
      }
      if (method === 'aiVault.deleteSession') {
        return { id: 'r', ok: true, result: { outcome: 'deleted' }, _meta: meta }
      }
      return { id: 'r', ok: false, error: { code: 'method_not_found', message: method } }
    }
  })
}))
// This client's store holds the paired machine only, never the WSL host it relays.
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    resolved.push(id)
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', pairingRevision: 3, runtimeId: 'windows-runtime', createdAt: 1 }
  },
  listEnvironments: async () => []
}))
vi.mock('../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://windows' })
}))

const { registerAiVaultHandlers, _internals } = await import('./ai-vault')
const { prepareAiVaultSessionResume } = await import('./ai-vault-resume')
const { configureRuntimeAiVaultSessionDelete } = await import('./ai-vault-delete')
const {
  scanRuntimeAiVaultSessions,
  prepareRuntimeAiVaultSessionResume,
  deleteRuntimeAiVaultSession,
  resolveRuntimeAiVaultSessionTitles
} = await import('../../ai-vault/runtime-hosts/runtime-session-scanner')
const { noteRelayedWslHostsListed, clearRelayedWslHostIdleMarksForTests } =
  await import('../runtime-environments/relayed-wsl/relayed-wsl-host-idle-marks')
const { advanceRuntimeEnvironmentTransportGeneration } =
  await import('../runtime-environments/connections/runtime-environment-transport-generation')

const target = { pairedEnvironmentId: 'windows', hostEnvironmentId: 'wsl:ubuntu' }
const environmentId = toRelayedWslHostEnvironmentId(target)
const executionHostId = toRuntimeExecutionHostId(environmentId)
const windowsHostId = toRuntimeExecutionHostId('windows')

function session(): AiVaultSession {
  return {
    id: 'codex:s1',
    executionHostId: 'local',
    agent: 'codex',
    sessionId: 's1',
    title: 'Fix the build',
    cwd: '/home/me/repo',
    branch: null,
    model: null,
    filePath: '/home/me/.codex/sessions/s1.jsonl',
    codexHome: '/home/me/.codex',
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-12-14T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: 'codex resume s1',
    subagent: null
  }
}

// The Windows machine's own leg: its direct socket is not under test here.
const windowsScans: AiVaultListArgs[] = []
function windowsList(args: AiVaultListArgs): AiVaultListResult {
  windowsScans.push(args)
  return {
    sessions: [{ ...session(), sessionId: 'w1', executionHostId: windowsHostId }],
    issues: [],
    scannedAt: '2026-12-14T00:00:00.000Z'
  }
}

// Wired as the desktop wires them (lazy-ai-vault-handlers.ts).
const options = {
  getUserDataPath: () => '/data',
  scanRuntimeAiVaultSessions: async (
    id: string,
    args: AiVaultListArgs,
    scan?: RuntimeAiVaultScanOptions
  ) => (id === 'windows' ? windowsList(args) : scanRuntimeAiVaultSessions('/data', id, args, scan)),
  prepareRuntimeSessionResume: (id: string, args: AiVaultPrepareSessionResumeRequest) =>
    prepareRuntimeAiVaultSessionResume('/data', id, args)
}
const list = (args: AiVaultListArgs = {}) =>
  _internals.listAiVaultSessions({ executionHostScope: executionHostId, ...args })
const idleHost: RelayedWslHostView = {
  environmentId,
  pairedEnvironmentId: 'windows',
  pairedName: 'Windows',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  idle: true
}
const listed = () => relayed.filter(({ method }) => method === 'aiVault.listSessions')

beforeEach(() => {
  snapshots.clear()
  relayed.length = 0
  resolved.length = 0
  windowsScans.length = 0
  clearRelayedWslHostIdleMarksForTests()
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
  _internals.resetAiVaultCacheForTests()
  registerAiVaultHandlers(options, { handle: () => {} })
  configureRuntimeAiVaultSessionDelete((id, args) => deleteRuntimeAiVaultSession('/data', id, args))
})

describe('Agent Session History for a WSL host relayed through a paired machine', () => {
  it('lists the host’s sessions through the machine’s relay', async () => {
    const result = await list()
    expect(result.issues).toEqual([])
    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({
      executionHostId,
      sessionId: 's1',
      // Fenced to the paired machine's pairing, which every relayed call is checked on.
      hostPairingRevision: 3
    })
    expect(relayed.map(({ method, envelope }) => [method, envelope])).toEqual([
      ['aiVault.listSessions', { executionHost: 'runtime:wsl%3Aubuntu' }]
    ])
    // Only the paired machine is looked up here; the relayed id never is.
    expect(resolved).not.toContain(environmentId)
  })

  it('sends an automatic refresh as a poll even with no idle mark cached; a person’s list is not', async () => {
    // Nothing cached says the host is idle (a reconnect can flush calls before the list lands).
    await list({ background: true })
    expect(listed()).toEqual([
      expect.objectContaining({ send: expect.objectContaining({ idlePassive: true }) })
    ])
    relayed.length = 0
    // Selecting the host, or pressing refresh, is the person's: it goes as a call.
    await list({ force: true })
    expect(listed()).toHaveLength(1)
    expect(listed()[0]!.send.idlePassive).not.toBe(true)
  })

  it('never joins a person’s list to an automatic refresh’s scan', async () => {
    await Promise.all([list({ background: true }), list()])
    expect(listed().map(({ send }) => send.idlePassive === true)).toEqual([true, false])
  })

  it('never joins a conditional list (no fingerprint yet) to an unconditional one', async () => {
    await Promise.all([list({ afterFingerprint: null }), list()])
    expect(listed().map(({ params }) => params)).toEqual([
      expect.objectContaining({ afterFingerprint: null }),
      expect.not.objectContaining({ afterFingerprint: null })
    ])
  })

  it('never wakes a host its machine listed idle on a list nobody tagged', async () => {
    noteRelayedWslHostsListed('windows', [idleHost])
    await list({ force: true })
    expect(listed()).toEqual([
      expect.objectContaining({ send: expect.objectContaining({ idlePassive: true }) })
    ])
  })

  it.each([
    [executionHostId, undefined, undefined],
    ['all', 'History', 'Sidebar']
  ] as const)(
    'keeps a warm runtime leg for %s when only the local scan is transient',
    async (executionHostScope, beforeTitle, afterTitle) => {
      const local = await import('./ai-vault-local-scan')
      const scan = vi
        .spyOn(local, 'scanLocalAiVaultSessionsAsIssue')
        .mockImplementation(async (args) => ({
          sessions: [
            {
              ...session(),
              id: 'codex:local',
              sessionId: 'local',
              title: args?.transientLocalList ? 'Sidebar' : 'History'
            }
          ],
          issues: [],
          scannedAt: '2026-12-14T00:00:00.000Z'
        }))
      onTestFinished(() => {
        scan.mockRestore()
      })
      let online = true
      registerAiVaultHandlers(
        {
          ...options,
          getActiveRuntimeAiVaultHostInfos: () => [{ environmentId, executionHostId }],
          scanRuntimeAiVaultSessions: async (id, args, opts) => {
            if (!online) {
              throw new Error('Remote unavailable')
            }
            return options.scanRuntimeAiVaultSessions(id, args, opts)
          }
        },
        { handle: () => {} }
      )
      const first = await list({ executionHostScope })
      const remote = first.sessions.filter((row) => row.executionHostId === executionHostId)
      expect(remote).toHaveLength(1)
      online = false
      const next = await list({ executionHostScope, transientLocalList: true })
      expect(next.issues).toEqual([])
      expect(next.sessions).toEqual(expect.arrayContaining(remote))
      const localTitle = (result: AiVaultListResult) =>
        result.sessions.find((row) => row.executionHostId === 'local')?.title
      expect(localTitle(first)).toBe(beforeTitle)
      expect(localTitle(next)).toBe(afterTitle)
      const forced = await list({ executionHostScope, transientLocalList: true, force: true })
      expect(forced.issues).toContainEqual(expect.objectContaining({ kind: 'host' }))
      expect(forced.sessions.some((row) => row.executionHostId === executionHostId)).toBe(false)
    }
  )

  it('rescans the host once its machine’s control connection is re-created', async () => {
    await list()
    await list()
    // A second list inside the cache's lifetime is served from it.
    expect(listed()).toHaveLength(1)
    advanceRuntimeEnvironmentTransportGeneration('windows')
    await list()
    expect(listed()).toHaveLength(2)
  })

  it('keeps the machine’s own list and its WSL host’s apart', async () => {
    const windows = await list({ executionHostScope: windowsHostId })
    const wsl = await list()
    expect(windows.sessions.map((row) => [row.executionHostId, row.sessionId])).toEqual([
      [windowsHostId, 'w1']
    ])
    expect(wsl.sessions.map((row) => [row.executionHostId, row.sessionId])).toEqual([
      [executionHostId, 's1']
    ])
    expect(windowsScans).toHaveLength(1)
    expect(listed()).toHaveLength(1)
  })

  it('syncs tab titles from the host as a poll, even with no idle mark cached', async () => {
    await resolveRuntimeAiVaultSessionTitles('/data', environmentId, {
      requests: [{ agent: 'codex', sessionId: 's1' }]
    })
    expect(relayed).toEqual([
      expect.objectContaining({
        method: 'aiVault.resolveSessionTitles',
        envelope: { executionHost: 'runtime:wsl%3Aubuntu' },
        send: expect.objectContaining({ idlePassive: true })
      })
    ])
  })

  it('is refused before sending when the machine can’t relay', async () => {
    snapshots.set('windows', { verification: 'verified', status: { capabilities: [] } })
    const result = await list()
    expect(result.sessions).toEqual([])
    expect(result.issues[0]?.message).toMatch(/WSL host runs on/)
    expect(relayed).toEqual([])
  })

  it('resumes a listed session through the machine’s relay', async () => {
    // The panel resumes a row it listed, on the host that row names.
    const [row] = (await list()).sessions
    relayed.length = 0
    await expect(
      prepareAiVaultSessionResume(
        {
          agent: row!.agent,
          sessionId: row!.sessionId,
          filePath: row!.filePath,
          codexHome: row!.codexHome,
          executionHostId: row!.executionHostId
        },
        options
      )
    ).resolves.toEqual({ useRealCodexHome: true })
    expect(relayed.map(({ method, envelope }) => [method, envelope])).toEqual([
      ['aiVault.prepareSessionResume', { executionHost: 'runtime:wsl%3Aubuntu', personAsked: true }]
    ])
  })

  it('deletes a listed session only under the pairing its row was read through', async () => {
    const [row] = (await list()).sessions
    const args = {
      agent: row!.agent,
      sessionId: row!.sessionId,
      filePath: row!.filePath,
      executionHostId: row!.executionHostId
    }
    relayed.length = 0
    await expect(
      _internals.deleteAiVaultSession({
        ...args,
        expectedEnvironmentPairingRevision: row!.hostPairingRevision
      })
    ).resolves.toEqual({ outcome: 'deleted' })
    expect(relayed.map(({ method, envelope }) => [method, envelope])).toEqual([
      ['aiVault.deleteSession', { executionHost: 'runtime:wsl%3Aubuntu', personAsked: true }]
    ])
    // A re-pair of the machine since the row was read refuses the delete before sending.
    relayed.length = 0
    await expect(
      _internals.deleteAiVaultSession({ ...args, expectedEnvironmentPairingRevision: 2 })
    ).resolves.toMatchObject({ outcome: 'failed' })
    expect(relayed).toEqual([])
  })
})

// QA: Refresh, a host pick, Resume and Delete on an idle-stopped relayed host were refused ("can't
// reach this WSL host"). Each is a person's: it goes as a call, which the machine wakes the host for.
describe('a person’s action on a relayed WSL host its machine listed idle', () => {
  const row = { ...session(), executionHostId }
  const wakes = () => relayed.map(({ method, send }) => [method, send.idlePassive === true])

  beforeEach(() => noteRelayedWslHostsListed('windows', [idleHost]))

  it('lists the host as a call for a person’s Refresh or host pick', async () => {
    await list({ wake: true, force: true })
    expect(wakes()).toEqual([['aiVault.listSessions', false]])
    // It waits through the host's start rather than timing out first.
    expect(relayed[0]!.timeoutMs).toBeGreaterThanOrEqual(RELAYED_WSL_WAKE_BUDGET_MS)
    expect(relayed[0]!.send.responseTimeoutMs).toBeGreaterThanOrEqual(RELAYED_WSL_WAKE_BUDGET_MS)
  })

  it('still lists it as a poll for an automatic refresh, whatever else it carries', async () => {
    await list({ background: true, wake: true })
    expect(wakes()).toEqual([['aiVault.listSessions', true]])
  })

  it('never wakes it from an All-hosts list', async () => {
    registerAiVaultHandlers(
      {
        ...options,
        getActiveRuntimeAiVaultHostInfos: () => [{ environmentId, executionHostId }]
      },
      { handle: () => {} }
    )
    await list({ executionHostScope: 'all', wake: true })
    expect(wakes()).toEqual([['aiVault.listSessions', true]])
  })

  it('resumes as a call', async () => {
    await prepareAiVaultSessionResume(
      {
        agent: row.agent,
        sessionId: row.sessionId,
        filePath: row.filePath,
        codexHome: row.codexHome,
        executionHostId
      },
      options
    )
    expect(wakes()).toEqual([['aiVault.prepareSessionResume', false]])
  })

  it('deletes as a call', async () => {
    await expect(
      _internals.deleteAiVaultSession({
        agent: row.agent,
        sessionId: row.sessionId,
        filePath: row.filePath,
        executionHostId,
        expectedEnvironmentPairingRevision: 3
      })
    ).resolves.toEqual({ outcome: 'deleted' })
    expect(wakes()).toEqual([['aiVault.deleteSession', false]])
  })
})
