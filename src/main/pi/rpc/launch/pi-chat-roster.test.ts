import { mkdtempDisposableSync } from 'node:fs'
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, it, vi } from 'vitest'
import type { AgentHookAdmission } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { startAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import {
  ProviderRelayOpenWork,
  ProviderRelayWorkReader
} from '../../../daemon/provider-relay/provider-relay-work-markers'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { structuredAgentSettingGates } from '../../../runtime/agent-session/launch/structured-agent-setting-gates'
import { getPiAgentStatusExtensionSource } from '../../managed-extensions/agent-status/agent-status-extension-source'
import {
  type AgentStatusExtensionHarness,
  createAgentStatusExtensionHarness
} from '../../managed-extensions/agent-status/agent-status-extension-test-harness'
import {
  complete,
  exitRunner,
  startChild,
  startWorkflow,
  WORKFLOW
} from '../../managed-extensions/agent-status/agent-status-subagent-event-fixtures'
import { PI_RPC_AGENT } from '../../rpc-agent-definition'
import { piLaunchKey } from '../relay/pi-relay-launch'
import { PI_RELAY_WORK_MARKERS } from '../relay/pi-relay-markers'
import { PI_RPC_SUBAGENTS_CHANNEL, PiRpcChildWorkRoster } from '../rpc-child-work-roster'
import { buildPiRpcLaunch } from './rpc-launch'
import { piRpcLaunchPart } from './rpc-launch-resolution'

vi.mock('../../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: () => true
}))

const admission: AgentHookAdmission = { version: 3, phase: 'settled' }

async function launch(
  root: string,
  agentStatusHooksEnabled: boolean,
  agentHookAdmission?: AgentHookAdmission
) {
  const record = agentSessionRecordFixture({
    sessionId: 'pi-chat',
    provider: 'pi',
    accountHome: { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'account') }
  })
  const { piExtensionPolicy } = structuredAgentSettingGates(() => ({
    workspaceDir: root,
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: '',
    branchPrefixCustom: '',
    agentStatusHooksEnabled,
    agentHookAdmission
  }))
  const resolve = composeStructuredLaunch(
    PI_RPC_AGENT,
    {
      store: {
        selectWritableRecord: () => ({ kind: 'writable', record }),
        requireWritableRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => root,
      resolveBaseEnvironment: async () => ({ PATH: '' }),
      resolveAgentEnvironment: async () => ({ PATH: '' })
    },
    piRpcLaunchPart({
      extensionPolicy: piExtensionPolicy,
      dataDirectory: join(root, 'data'),
      resolveCommand: () => join(root, 'bin', 'pi'),
      probeVersion: async () => ({ version: '1.8.0' }),
      ensureBackgroundWorkBridge: async () => null
    })
  )
  return resolve({
    spawnToken: 'test',
    identity: {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'pi',
      providerHandle: null
    }
  })
}

it('keeps legacy relay keys and isolates the roster from the agent home across restarts', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const root = dir.path
  const old = await launch(root, false)
  expect(await readdir(root)).toEqual([])
  const keyInput = { command: 'pi', cwd: 'workspace', fullAccess: true, previous: null }
  expect(piLaunchKey(keyInput)).toBe('fac6116a9580c5b849e8ae76')
  expect(piLaunchKey(keyInput, true)).toBe('6d6458946b2d24c29d488495')
  const current = await launch(root, false, admission)
  expect(piLaunchKey(current)).not.toBe(piLaunchKey(old))
  expect(piLaunchKey(await launch(root, true, { version: 3, phase: 'waiting' }))).toBe(
    piLaunchKey(current)
  )
  expect(await readdir(root)).toEqual(['data'])
  const extensions = join(root, 'account', 'extensions')
  await mkdir(extensions, { recursive: true })
  const userFile = join(extensions, 'orca-agent-status.ts')
  await writeFile(userFile, '// user owned')
  expect((await launch(root, true, admission)).rosterExtension).toBe(current.rosterExtension)
  expect(await readFile(userFile, 'utf8')).toBe('// user owned')
})

it.each(['clean', 'managed first', 'roster first'])(
  'delivers one live and completed row through reload and detached idle (%s)',
  async (order) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
    const root = dir.path
    const sources: string[] = []
    if (order !== 'clean') {
      const managed = await launch(root, true, admission)
      expect(managed.rosterExtension).toBeUndefined()
      sources.push(
        await readFile(join(root, 'account', 'extensions', 'orca-agent-status.ts'), 'utf8')
      )
    }
    const { args, env } = buildPiRpcLaunch(await launch(root, false, admission))
    expect(env?.ORCA_STRUCTURED_SESSION).toBe('1')
    const file = join(root, 'data', 'pi-native-chat', 'orca-subagents.ts')
    expect(args.slice(-2)).toEqual(['--extension', file])
    const source = await readFile(file, 'utf8')
    if (order === 'managed first') {
      sources.push(source)
    } else {
      sources.unshift(source)
    }
    const pi = createAgentStatusExtensionHarness({
      kind: 'pi',
      extensionSources: sources,
      env: { ...env, ORCA_PANE_KEY: undefined }
    })
    const evidence: AgentChildWorkEvidence[] = []
    const chat = new PiRpcChildWorkRoster(
      (rows) => evidence.push(...rows),
      PI_RPC_SUBAGENTS_CHANNEL
    )
    const reader = new ProviderRelayWorkReader(PI_RELAY_WORK_MARKERS.markers)
    const work = new ProviderRelayOpenWork({})
    const ui = {
      setStatus(statusKey: string, statusText?: string) {
        const frame = {
          type: 'extension_ui_request',
          id: 'st-1',
          method: 'setStatus',
          statusKey,
          statusText
        }
        chat.receive(frame)
        for (const change of reader.read(JSON.stringify(frame))) {
          work.apply(change)
        }
      }
    }
    await pi.callHook('session_start', {}, { ui })
    for (const channel of [
      'task:subagent:lifecycle',
      'subagent:async-started',
      'subagent:async-complete',
      'subagent:process-terminal'
    ]) {
      expect(pi.piEventListenerCount(channel)).toBe(1)
    }
    pi.emitPiEvent('subagent:async-started', { runId: 'a', agent: 'research' })
    await Promise.resolve()
    expect(chat.liveIds()).toEqual(['a'])
    expect(evidence).toMatchObject([{ type: 'live', child: { agentType: 'research' } }])
    expect(work.busy).toBe(true)
    await pi.reloadPi()
    await pi.callHook('session_start', { reason: 'reload' }, { ui })
    expect(pi.piEventListenerCount('subagent:async-started')).toBe(1)
    await pi.reloadPi([source])
    await pi.callHook('session_start', { reason: 'reload' }, { ui })
    expect(pi.piEventListenerCount('subagent:async-complete')).toBe(1)
    pi.emitPiEvent('subagent:async-complete', { runId: 'a', success: true })
    await Promise.resolve()
    expect(evidence.at(-1)).toMatchObject({
      type: 'ended',
      handle: { id: 'a' },
      outcome: 'succeeded'
    })
    expect(work.busy).toBe(false)
  }
)

it('keeps managed completions live until Pi removes subscriptions on reload', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const { rosterExtension } = await launch(dir.path, false, admission)
  if (!rosterExtension) {
    throw new Error('Missing roster extension')
  }
  const pi = createAgentStatusExtensionHarness({
    kind: 'pi',
    extensionSources: [
      await readFile(rosterExtension, 'utf8'),
      getPiAgentStatusExtensionSource('pi')
    ],
    env: { ORCA_STRUCTURED_SESSION: '1', ORCA_PANE_KEY: undefined }
  })
  await pi.callHook('session_start', {})
  startChild(pi, 'a')
  expect(pi.rosterSizes()).toEqual([1, 1, 0])
  await pi.callHook('session_shutdown', { reason: 'reload' })
  complete(pi, 'a')
  expect(pi.rosterSizes()).toEqual([0, 0, 0])
})

async function timedRoster(root: string, onTestFinished: (cleanup: () => void) => void) {
  const { rosterExtension } = await launch(root, false, admission)
  if (!rosterExtension) {
    throw new Error('Missing roster extension')
  }
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  return createAgentStatusExtensionHarness({
    kind: 'pi',
    extensionSources: [await readFile(rosterExtension, 'utf8')],
    env: { ORCA_STRUCTURED_SESSION: '1', ORCA_PANE_KEY: undefined }
  })
}

async function captureRoster(pi: AgentStatusExtensionHarness) {
  const evidence: AgentChildWorkEvidence[] = []
  const chat = new PiRpcChildWorkRoster((rows) => evidence.push(...rows), PI_RPC_SUBAGENTS_CHANNEL)
  await pi.callHook(
    'session_start',
    {},
    {
      ui: {
        setStatus(statusKey, statusText) {
          chat.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey, statusText })
        }
      }
    }
  )
  return { chat, evidence }
}

function countRosterVisits(pi: AgentStatusExtensionHarness) {
  let visits = 0
  for (const ids of [pi.rosterActive(), pi.rosterActive('nativeCandidates')]) {
    if (!ids) {
      continue
    }
    ids[Symbol.iterator] = function* () {
      for (const id of ids.values()) {
        visits++
        yield id
      }
      return undefined
    }
  }
  return () => {
    const count = visits
    visits = 0
    return count
  }
}

it('bounds native snapshot visits to visible rows and promotes the next sibling', async ({
  onTestFinished
}) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const pi = await timedRoster(dir.path, onTestFinished)
  const { chat, evidence } = await captureRoster(pi)
  const visits = countRosterVisits(pi)
  for (let i = 0; i < 1000; i++) {
    pi.emitPiEvent('subagent:async-started', { id: `lead${i}`, mode: 'workflow' })
  }
  await Promise.resolve()
  expect(visits()).toBe(0)
  startChild(pi, 'child')
  await Promise.resolve()
  expect(chat.liveIds()).toEqual(['child'])
  exitRunner(pi, 'child')
  await Promise.resolve()
  expect(chat.liveIds()).toEqual([])
  expect(visits()).toBe(1)

  for (let i = 0; i < 1000; i++) {
    startChild(pi, `s${i}`)
  }
  await Promise.resolve()
  expect(chat.liveIds()).toHaveLength(256)
  expect(visits()).toBe(256)
  startChild(pi, 'tail')
  await Promise.resolve()
  exitRunner(pi, 'tail')
  await Promise.resolve()
  complete(pi, 's999')
  await Promise.resolve()
  expect(visits()).toBe(0)
  exitRunner(pi, 's0')
  await Promise.resolve()
  expect(chat.liveIds().at(-1)).toBe('s256')
  expect(visits()).toBe(256)
  complete(pi, 'child')
  await Promise.resolve()
  expect(evidence.at(-1)).toMatchObject({
    type: 'ended',
    handle: { id: 'child' },
    outcome: 'succeeded'
  })
})

it('skips native rebuilds for lead starts and expiry but publishes children and late outcomes', async ({
  onTestFinished
}) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const pi = await timedRoster(dir.path, onTestFinished)
  const { chat } = await captureRoster(pi)
  const visits = countRosterVisits(pi)
  for (let i = 0; i < 100; i++) {
    startChild(pi, `live-${i}`, 'other')
  }
  await Promise.resolve()
  const siblings = chat.liveIds()
  expect(siblings).toHaveLength(100)
  visits()
  startWorkflow(pi)
  await Promise.resolve()
  expect(visits()).toBe(0)
  startChild(pi, 'first')
  await Promise.resolve()
  expect(chat.liveIds()).toEqual([...siblings, 'first'])
  await pi.reloadPi()
  const resumed = await captureRoster(pi)
  const resumedVisits = countRosterVisits(pi)
  complete(pi, WORKFLOW)
  await Promise.resolve()
  expect(resumed.chat.liveIds()).toEqual(siblings)
  for (let i = 0; i < 12; i++) {
    startChild(pi, String(i))
    await Promise.resolve()
    exitRunner(pi, String(i))
    await Promise.resolve()
    resumedVisits()
    await vi.advanceTimersByTimeAsync(1000)
    expect(resumedVisits()).toBe(0)
  }
  expect(pi.rosterSizes()).toEqual([101, 101, 1])
  complete(pi, '0')
  await Promise.resolve()
  expect(resumed.evidence.at(-1)).toMatchObject({
    type: 'ended',
    handle: { id: '0' },
    outcome: 'succeeded'
  })
})

it('retires exited workflow children and accepts late outcomes and reused IDs', async ({
  onTestFinished
}) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const pi = await timedRoster(dir.path, onTestFinished)
  const { chat, evidence } = await captureRoster(pi)
  for (let i = 1; i <= 1000; i++) {
    const id = `p${i}`
    pi.emitPiEvent('subagent:async-started', { id, mode: 'workflow' })
    startChild(pi, `c${i}`, id)
    await Promise.resolve()
    exitRunner(pi, `c${i}`)
    if (i === 100 || i === 1000) {
      expect(vi.getTimerCount()).toBe(1)
    }
    complete(pi, id)
    await Promise.resolve()
    if (i === 100 || i === 1000) {
      expect(pi.rosterSizes()).toEqual([0, 0, 0])
      expect(vi.getTimerCount()).toBe(0)
    }
  }
  complete(pi, 'c1')
  await Promise.resolve()
  expect(evidence.at(-1)).toMatchObject({
    type: 'ended',
    handle: { id: 'c1' },
    outcome: 'succeeded'
  })
  startChild(pi, 'c1')
  await Promise.resolve()
  expect(chat.liveIds()).toEqual(['c1'])
})

it('retires each runner after its grace during a continuous 1 Hz exit stream', async ({
  onTestFinished
}) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const pi = await timedRoster(dir.path, onTestFinished)
  await pi.callHook('session_start', {})
  startWorkflow(pi)
  const details = pi.rosterDetails()
  assert.isDefined(details)
  for (let i = 0; i < 10; i++) {
    startChild(pi, String(i))
    exitRunner(pi, String(i))
    if (i === 4) {
      await pi.reloadPi()
      await pi.callHook('session_start', { reason: 'reload' })
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect([...details.keys()]).toEqual([WORKFLOW, String(i)])
    expect(pi.rosterSizes()).toEqual([2, 2, 1])
    expect(vi.getTimerCount()).toBe(1)
  }
  await vi.advanceTimersByTimeAsync(1000)
  expect(pi.rosterSizes()).toEqual([1, 1, 0])
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds visits for 1,000 completions and clears inherited children by parent', async () => {
  const pi = createAgentStatusExtensionHarness({
    kind: 'pi',
    env: { ORCA_STRUCTURED_SESSION: '1', ORCA_PANE_KEY: undefined }
  })
  await pi.callHook('session_start', {})
  for (let i = 0; i < 1000; i++) {
    startChild(pi, String(i))
  }
  await Promise.resolve()
  const details = pi.rosterDetails()
  assert.isDefined(details)
  let visits = 0
  details[Symbol.iterator] = function* () {
    for (const entry of details.entries()) {
      visits++
      yield entry
    }
    return undefined
  }
  for (let i = 0; i < 1000; i++) {
    complete(pi, String(i))
  }
  expect(visits).toBeLessThanOrEqual(1000)
  expect(pi.rosterSizes()).toEqual([0, 0, 0])

  startWorkflow(pi)
  startChild(pi, 'inherited')
  startChild(pi, 'other', 'another-parent')
  await pi.reloadPi()
  await pi.callHook('session_start', { reason: 'reload' })
  startChild(pi, 'current')
  complete(pi, WORKFLOW)
  expect([...details.keys()]).toEqual(['other', 'current'])
})

it('keeps direct and relay launches usable when the optional roster cannot be cached', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const root = dir.path
  const legacy = await launch(root, false)
  await mkdir(join(root, 'data', 'pi-native-chat', 'orca-subagents.ts'), { recursive: true })
  const current = await launch(root, false, admission)
  expect(buildPiRpcLaunch(current).args).toEqual(buildPiRpcLaunch(legacy).args)
  expect(piLaunchKey(current)).toBe(piLaunchKey(legacy))
  expect(await readdir(root)).toEqual(['data'])
})

it('reconciles managed reload interval exits and starts while keeping quiet reloads silent', async ({
  onTestFinished
}) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  for (const n of [100, 1000]) {
    const cap = Math.min(n, 256)
    const pi = createAgentStatusExtensionHarness({
      kind: 'pi',
      env: { ORCA_STRUCTURED_SESSION: '1', ORCA_PANE_KEY: undefined }
    })
    let frames = 0
    const chat = new PiRpcChildWorkRoster(() => {}, PI_RPC_SUBAGENTS_CHANNEL)
    const ui = {
      setStatus(statusKey: string, statusText?: string) {
        frames++
        chat.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey, statusText })
      }
    }
    await pi.callHook('session_start', {}, { ui })
    for (let i = 0; i < n; i++) {
      startChild(pi, `s${i}`)
    }
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(cap)

    frames = 0
    await pi.reloadPi()
    await pi.callHook('session_start', { reason: 'reload' }, { ui })
    await Promise.resolve()
    expect(frames).toBe(0)
    expect(chat.liveIds()).toHaveLength(cap)

    await pi.reloadPi()
    exitRunner(pi, 's0')
    await pi.callHook('session_start', { reason: 'reload' }, { ui })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(3000)
    expect(chat.liveIds()).not.toContain('s0')
    expect(chat.liveIds()).toHaveLength(n === 100 ? 99 : 256)
    if (n === 1000) {
      expect(chat.liveIds()).toContain('s256')
    }

    frames = 0
    await pi.reloadPi()
    for (let i = 1; i < n; i++) {
      exitRunner(pi, `s${i}`)
    }
    await pi.callHook('session_start', { reason: 'reload' }, { ui })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(3000)
    expect(frames).toBe(1)
    expect(chat.liveIds()).toEqual([])
    expect(pi.rosterSizes()).toEqual([0, 0, 0])

    await pi.reloadPi()
    for (let i = 0; i < n; i++) {
      startChild(pi, `s${i}`)
    }
    await pi.callHook('session_start', { reason: 'reload' }, { ui })
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(cap)
    startChild(pi, 's0')
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(cap)
  }
})

function countRowEncodings(onTestFinished: (cleanup: () => void) => void) {
  let count = 0
  const original = Buffer.byteLength
  const spy = vi.spyOn(Buffer, 'byteLength').mockImplementation((value, encoding) => {
    if (
      typeof value === 'string' &&
      value.startsWith('{"id":') &&
      value.includes('"state":"working"')
    ) {
      count++
    }
    return original(value, encoding)
  })
  onTestFinished(() => {
    spy.mockRestore()
  })
  return () => {
    const taken = count
    count = 0
    return taken
  }
}

it('bounds byte-limited fallback appends to one row encoding and preserves holes and promotion', async ({
  onTestFinished
}) => {
  const escAgent = '\u0007'.repeat(40)
  const escDesc = '\u0007'.repeat(160)
  const rowEncodings = countRowEncodings(onTestFinished)
  for (const rejected of [100, 1000]) {
    using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
    const pi = await timedRoster(dir.path, onTestFinished)
    vi.setSystemTime(1_700_000_000_000)
    let frames = 0
    const chat = new PiRpcChildWorkRoster(() => {}, PI_RPC_SUBAGENTS_CHANNEL)
    const ui = {
      setStatus(statusKey: string, statusText?: string) {
        frames++
        chat.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey, statusText })
      }
    }
    await pi.callHook('session_start', {}, { ui })
    for (let i = 0; i < 161 + rejected; i++) {
      pi.emitPiEvent('subagent:async-started', {
        id: `s${i}`,
        mode: 'single',
        agent: escAgent,
        description: escDesc
      })
    }
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(161)

    rowEncodings()
    frames = 0
    for (let sec = 0; sec < 12; sec++) {
      pi.emitPiEvent('subagent:async-started', {
        id: `c${sec}`,
        mode: 'single',
        agent: escAgent,
        description: escDesc
      })
      await Promise.resolve()
      exitRunner(pi, `c${sec}`)
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(rowEncodings()).toBe(12)
    expect(frames).toBe(0)

    for (let i = 0; i < 30; i++) {
      startChild(pi, `small${i}`)
      await Promise.resolve()
    }
    const smallFitted = chat.liveIds().filter((id) => id.startsWith('small'))
    expect(smallFitted).toHaveLength(21)
    expect(smallFitted.at(-1)).toBe('small20')

    exitRunner(pi, 's0')
    await Promise.resolve()
    expect(chat.liveIds()).not.toContain('s0')
    expect(chat.liveIds()).toContain('s161')
  }
})

it('delivers roster-only completions arriving between reload shutdown and replacement session_start', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const { rosterExtension } = await launch(dir.path, false, admission)
  if (!rosterExtension) {
    throw new Error('Missing roster extension')
  }
  const pi = createAgentStatusExtensionHarness({
    kind: 'pi',
    extensionSources: [await readFile(rosterExtension, 'utf8')],
    env: { ORCA_STRUCTURED_SESSION: '1', ORCA_PANE_KEY: undefined }
  })
  const evidence: AgentChildWorkEvidence[] = []
  const chat = new PiRpcChildWorkRoster((rows) => evidence.push(...rows), PI_RPC_SUBAGENTS_CHANNEL)
  const ui = {
    setStatus(statusKey: string, statusText?: string) {
      chat.receive({ type: 'extension_ui_request', method: 'setStatus', statusKey, statusText })
    }
  }
  await pi.callHook('session_start', {}, { ui })
  startChild(pi, 'a')
  await Promise.resolve()
  expect(chat.liveIds()).toEqual(['a'])

  await pi.callHook('session_shutdown', { reason: 'reload' })
  complete(pi, 'a')
  await pi.reloadPi()
  await pi.callHook('session_start', { reason: 'reload' }, { ui })
  await Promise.resolve()
  expect(pi.rosterSizes()).toEqual([0, 0, 0])
  expect(chat.liveIds()).toEqual([])
  expect(evidence.at(-1)).toMatchObject({
    type: 'ended',
    handle: { id: 'a' },
    outcome: 'succeeded'
  })
})

it('uses the roster fallback without writing managed Pi hooks while birth proof is pending', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
  const root = dir.path
  const footprint = Promise.withResolvers<'absent'>()
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettingsAndFlush: async () => {} },
    {
      active: true,
      isServeMode: false,
      rootTrace: 'absent',
      readFootprint: () => footprint.promise
    }
  )
  assert.isNotNull(proof)
  const { piExtensionPolicy } = structuredAgentSettingGates(() => ({
    workspaceDir: root,
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: '',
    branchPrefixCustom: '',
    agentStatusHooksEnabled: true
  }))
  try {
    expect(piExtensionPolicy?.()).toEqual({ managed: false, rosterFallback: true })
    const held = await launch(root, true)
    expect(held.rosterExtension).toBeDefined()
    expect(await readdir(root)).toEqual(['data'])
  } finally {
    footprint.resolve('absent')
    await proof
  }
  expect(piExtensionPolicy?.()).toEqual({ managed: true, rosterFallback: false })
})
