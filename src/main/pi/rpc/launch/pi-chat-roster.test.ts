import { build } from 'esbuild'
import { execFileSync, spawnSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { mkdtempDisposableSync } from 'node:fs'
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentHookAdmission } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { captureRoster, rosterHarness } from './pi-chat-roster-test-harness'
import { ProviderRelayOpenWork } from '../../../daemon/provider-relay/provider-relay-work-markers'
import type { AgentStatusExtensionHarness } from '../../managed-extensions/agent-status/agent-status-extension-test-harness'
import { startAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { createPiRpcLaunchResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { structuredAgentSettingGates } from '../../../runtime/agent-session/launch/structured-agent-setting-gates'
import {
  getPiAgentStatusExtensionSource,
  getPiChatRosterExtensionSource
} from '../../managed-extensions/agent-status/agent-status-extension-source'
import * as events from '../../managed-extensions/agent-status/agent-status-subagent-event-fixtures'
import { piLaunchKey } from '../relay/pi-relay-launch'
import { buildPiRpcLaunch } from './rpc-launch'

vi.mock('../../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: () => true
}))

const tempRoot = () => mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
const admission: AgentHookAdmission = { version: 3, phase: 'settled' }

function gates(agentStatusHooksEnabled: boolean, agentHookAdmission?: AgentHookAdmission) {
  return structuredAgentSettingGates(() =>
    createGlobalSettingsFixture({ agentStatusHooksEnabled, agentHookAdmission })
  )
}

function launch(root: string, enabled: boolean, consent?: AgentHookAdmission) {
  const record = agentSessionRecordFixture({
    sessionId: 'pi-chat',
    provider: 'pi',
    accountHome: { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'account') }
  })
  const resolve = createPiRpcLaunchResolver({
    store: { getRecord: () => record, pinLaunchDirectory: async () => record },
    resolveWorkspacePath: async () => root,
    extensionPolicy: gates(enabled, consent).piExtensionPolicy,
    dataDirectory: join(root, 'data'),
    resolveCommand: () => join(root, 'bin', 'pi'),
    probeVersion: async () => ({ version: '1.8.0' }),
    ensureBackgroundWorkBridge: async () => null
  })
  return resolve(
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'pi',
      providerHandle: null
    },
    'test'
  )
}

it('keeps legacy relay keys and isolates the roster from the agent home across restarts', async () => {
  using dir = tempRoot()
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

it('keeps direct and relay launches usable when the optional roster cannot be cached', async () => {
  using dir = tempRoot()
  const root = dir.path
  const legacy = await launch(root, false)
  await mkdir(join(root, 'data', 'pi-native-chat', 'orca-subagents.ts'), { recursive: true })
  const current = await launch(root, false, admission)
  expect(buildPiRpcLaunch(current).args).toEqual(buildPiRpcLaunch(legacy).args)
  expect(piLaunchKey(current)).toBe(piLaunchKey(legacy))
  expect(await readdir(root)).toEqual(['data'])
})

it.each(['clean', 'managed first', 'roster first', 'old managed first', 'old roster first'])(
  'delivers one live and completed row through reload and detached idle (%s)',
  async (order) => {
    using dir = tempRoot()
    const root = dir.path
    const { args, env } = buildPiRpcLaunch(await launch(root, false, admission))
    expect(env?.ORCA_STRUCTURED_SESSION).toBe('1')
    const file = join(root, 'data', 'pi-native-chat', 'orca-subagents.ts')
    expect(args.slice(-2)).toEqual(['--extension', file])
    const source = await readFile(file, 'utf8')
    const previous = order.startsWith('old')
    const sources = [source]
    if (order !== 'clean') {
      expect((await launch(root, true, admission)).rosterExtension).toBeUndefined()
      const managed = join(root, 'account', 'extensions', 'orca-agent-status.ts')
      sources.push(previous ? await previousManagedSource() : await readFile(managed, 'utf8'))
    }
    const pi = rosterHarness(...(order.endsWith('managed first') ? sources.toReversed() : sources))
    const work = new ProviderRelayOpenWork({})
    const { chat, evidence, ctx } = await captureRoster(pi, work)
    expectListeners(pi)
    events.startAsync(pi, 'a', 'research')
    await Promise.resolve()
    expect(chat.liveIds()).toEqual(['a'])
    expect(evidence).toMatchObject([{ type: 'live', child: { agentType: 'research' } }])
    expect(work.busy).toBe(true)
    for (const next of previous ? [[source]] : [undefined, [source]]) {
      await pi.reloadPi(next)
      await pi.callHook('session_start', { reason: 'reload' }, ctx)
      expectListeners(pi)
    }
    events.complete(pi, 'a')
    await Promise.resolve()
    expect(evidence.at(-1)).toMatchObject({ handle: { id: 'a' }, outcome: 'succeeded' })
    expect(chat.liveIds()).toEqual([])
    expect(pi.rosterSizes()).toEqual([0, 0, 0])
    expect(work.busy).toBe(false)
  }
)

const fallback = getPiChatRosterExtensionSource()

function expectListeners(pi: AgentStatusExtensionHarness) {
  for (const channel of [
    'task:subagent:lifecycle',
    'subagent:async-started',
    'subagent:async-complete',
    'subagent:process-terminal'
  ]) {
    expect.soft(pi.piEventListenerCount(channel)).toBe(1)
    let deliveries = 0
    pi.emitPiEvent(channel, Object.defineProperty({}, 'runId', { get: () => void deliveries++ }))
    expect.soft(deliveries).toBe(1)
  }
}

async function previousManagedSource(): Promise<string> {
  // Pin the pre-roster generator so the compatibility case survives main advancing.
  const revision = '9bf6206475df72871b7ee478628e2d6dba042bc1'
  // CI's blobless clone would otherwise download the whole commit history here.
  if (spawnSync('git', ['--no-lazy-fetch', 'cat-file', '-e', revision]).status !== 0) {
    // Shallow checkouts still exercise a managed owner unaware of the fallback.
    return getPiAgentStatusExtensionSource().replace(
      /^ +(?:delete )?lifecycleState\.(?:shutdownOwner|detachFallback).*$/gm,
      ''
    )
  }
  const pathAtRevision = (path: string) =>
    `${revision}:${relative('.', path).replaceAll('\\', '/')}`
  const { outputFiles } = await build({
    entryPoints: ['src/main/pi/managed-extensions/agent-status/agent-status-extension-source.ts'],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'iife',
    globalName: 'previous',
    plugins: [
      {
        name: 'previous-status',
        setup(builder) {
          builder.onLoad({ filter: /agent-status[\\/].*-source\.ts$/ }, ({ path }) => ({
            contents: execFileSync('git', ['show', pathAtRevision(path)]),
            loader: 'ts'
          }))
        }
      }
    ]
  })
  const script = `${outputFiles[0].text}\nprevious.getPiAgentStatusExtensionSource()`
  return runInNewContext(script, { Buffer })
}

it('keeps managed completions live until Pi removes subscriptions on reload', async () => {
  const pi = rosterHarness(fallback, getPiAgentStatusExtensionSource('pi'))
  await pi.callHook('session_start', {})
  events.startChild(pi, 'a')
  expect(pi.rosterSizes()).toEqual([1, 1, 0])
  await pi.callHook('session_shutdown', { reason: 'reload' })
  events.complete(pi, 'a')
  expect(pi.rosterSizes()).toEqual([0, 0, 0])
})

it.each(['shutdown-exit', 'new-bus-complete', 'same-file-resume'])(
  'preserves managed child ownership across Pi registration replacement (%s)',
  async (scenario) => {
    for (const source of [getPiAgentStatusExtensionSource('pi'), fallback]) {
      const pi = rosterHarness(source)
      const { chat, ctx } = await captureRoster(pi)
      if (scenario === 'shutdown-exit') {
        events.startWorkflow(pi)
        events.startChild(pi, 'a')
      } else {
        events.startAsync(pi, 'a', 'research')
      }
      await Promise.resolve()
      expect(chat.liveIds()).toEqual(['a'])

      const resume = scenario === 'same-file-resume'
      if (resume) {
        await pi.replacePiSession('resume', 'a')
      } else if (scenario === 'shutdown-exit') {
        await pi.reloadPi(undefined, () => {
          events.exitRunner(pi, 'a')
          events.complete(pi, events.WORKFLOW)
        })
      } else {
        await pi.reloadPi()
        expect(pi.piEventListenerCount('subagent:async-complete')).toBe(1)
        events.complete(pi, 'a')
      }
      await pi.callHook('session_start', { reason: resume ? 'resume' : 'reload' }, ctx)
      await Promise.resolve()
      expect(chat.liveIds()).toEqual(resume ? ['a'] : [])
      expect(pi.rosterSizes()).toEqual(resume ? [1, 1, 0] : [0, 0, 0])
    }
  }
)

it.each([
  ['managed', [getPiAgentStatusExtensionSource('pi')]],
  ['fallback', [fallback]],
  ['managed and fallback', [getPiAgentStatusExtensionSource('pi'), fallback]]
])('reports how each `subagents:*` child ended (%s)', async (_, sources) => {
  const pi = rosterHarness(...sources)
  const { chat, evidence } = await captureRoster(pi)
  const endings = [
    ['done', 'completed', { status: 'steered' }, 'succeeded'],
    ['error', 'failed', { status: 'error' }, 'failed'],
    ['bare', 'failed', {}, 'failed'],
    ['stopped', 'failed', { status: 'stopped' }, 'cancelled'],
    ['aborted', 'failed', { status: 'aborted' }, 'cancelled']
  ] as const
  for (const [id, event, payload, outcome] of endings) {
    pi.emitPiEvent('subagents:started', { id, type: 'Explore', description: 'Look' })
    await Promise.resolve()
    expect(evidence.at(-1)).toMatchObject({ type: 'live', child: { agentType: 'Explore' } })
    pi.emitPiEvent(`subagents:${event}`, { id, type: 'Explore', ...payload })
    await Promise.resolve()
    expect(evidence.at(-1)).toMatchObject({ handle: { id }, outcome })
  }
  expect(chat.liveIds()).toEqual([])
  expect(evidence).toHaveLength(endings.length * 2)
  expect(pi.piEventListenerCount('subagents:failed')).toBe(1)
})

it.each([
  ['managed', false, getPiAgentStatusExtensionSource('pi')],
  ['managed', true, getPiAgentStatusExtensionSource('pi')],
  ['fallback', false, fallback],
  ['fallback', true, fallback]
])(
  'keeps reporting children whose sessions load Orca again (%s, fresh module: %s)',
  async (_, freshModule, source) => {
    const pi = rosterHarness(source)
    const { chat, evidence } = await captureRoster(pi)
    const child = { sessionManager: { getSessionId: () => 'child', getSessionFile: () => 'child' } }
    for (const id of ['a', 'b']) {
      pi.emitPiEvent('subagents:started', { id, type: 'Explore' })
      await Promise.resolve()
      expect(chat.liveIds()).toEqual([id])
      const callChildHook = pi.registerChildSession(freshModule)
      await callChildHook('session_start', { reason: 'startup' }, child)
      pi.emitPiEvent('subagents:completed', { id, type: 'Explore', status: 'completed' })
      await Promise.resolve()
      expect(evidence.at(-1)).toMatchObject({ handle: { id }, outcome: 'succeeded' })
      await callChildHook('session_shutdown', { reason: 'quit' }, child)
    }
    expect(pi.rosterSizes()).toEqual([0, 0, 0])
  }
)

it.each([
  ['managed', getPiAgentStatusExtensionSource('pi')],
  ['fallback', fallback]
])('never reports a workflow run as a child (%s)', async (_, source) => {
  const pi = rosterHarness(source)
  const { chat, evidence, ctx } = await captureRoster(pi)
  pi.emitPiEvent('subagents:workflow_started', { id: 'done', status: 'running' })
  pi.emitPiEvent('subagents:workflow_started', { id: 'late', status: 'running' })
  await Promise.resolve()
  expect(pi.rosterSizes()).toEqual([2, 2, 0])
  pi.emitPiEvent('subagents:workflow_settled', { id: 'done', status: 'completed' })
  await Promise.resolve()
  expect(pi.rosterSizes()).toEqual([1, 1, 0])
  await pi.callHook('session_shutdown', { reason: 'quit' }, ctx)
  pi.emitPiEvent('subagents:workflow_settled', { id: 'late', status: 'killed' })
  await Promise.resolve()
  expect(chat.liveIds()).toEqual([])
  expect(evidence).toEqual([])
})

it('replaces the child handlers of an older build on reload', async () => {
  const pi = rosterHarness(await previousManagedSource())
  const { ctx } = await captureRoster(pi)
  await pi.reloadPi([getPiAgentStatusExtensionSource('pi')])
  await pi.callHook('session_start', { reason: 'reload' }, ctx)
  pi.emitPiEvent('subagents:started', { id: 'a', type: 'Explore' })
  expect(pi.rosterSizes()).toEqual([1, 1, 0])
  await pi.callHook('session_shutdown', { reason: 'reload' }, ctx)
  expect(pi.rosterSizes()).toEqual([0, 0, 0])
})

it('uses the roster fallback without writing managed Pi hooks while birth proof is pending', async () => {
  using dir = tempRoot()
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
  const { piExtensionPolicy } = gates(true)
  try {
    expect(piExtensionPolicy?.()).toEqual({ managed: false, rosterFallback: true })
    expect((await launch(root, true)).rosterExtension).toBeDefined()
    expect(await readdir(root)).toEqual(['data'])
  } finally {
    footprint.resolve('absent')
    await proof
  }
  expect(piExtensionPolicy?.()).toEqual({ managed: true, rosterFallback: false })
})

it.each([100, 1000])(
  'skips unseen completions and reuses the prefix on tail exits behind %i rejects',
  async (n) => {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    onTestFinished(() => void vi.useRealTimers())
    const pi = rosterHarness(fallback)
    const { chat, ctx } = await captureRoster(pi)
    const escaped = { agent: '\u0007'.repeat(40), description: '\u0007'.repeat(160) }
    for (let i = 0; i < 161 + n; i++) {
      pi.emitPiEvent('subagent:async-started', { id: `s${i}`, mode: 'single', ...escaped })
    }
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(161)
    let encodings = 0
    const measure = Buffer.byteLength
    using _counter = vi.spyOn(Buffer, 'byteLength').mockImplementation((value, encoding) => {
      if (typeof value === 'string' && value.startsWith('{"id":')) {
        encodings++
      }
      return measure(value, encoding)
    })
    ctx.frames = 0
    for (let i = 0; i < 10; i++) {
      events.complete(pi, `s${n + 160 - i}`)
      await Promise.resolve()
    }
    expect.soft(ctx.frames).toBe(0)
    for (let i = 0; i < 10; i++) {
      events.startChild(pi, `small${i}`)
      await Promise.resolve()
      expect(encodings).toBe(1)
      expect(chat.liveIds().at(-1)).toBe(`small${i}`)
      encodings = 0
      events.exitRunner(pi, `small${i}`)
      await vi.advanceTimersByTimeAsync(1000)
      expect(encodings).toBe(0)
    }
    expect(chat.liveIds()).toHaveLength(161)
  }
)
