import { build } from 'esbuild'
import { execFileSync, spawnSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { mkdtempDisposableSync } from 'node:fs'
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { assert, expect, it, vi } from 'vitest'
import type { AgentHookAdmission } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { captureRoster, rosterHarness } from './pi-chat-roster-test-harness'
import { ProviderRelayOpenWork } from '../../../daemon/provider-relay/provider-relay-work-markers'
import type { AgentStatusExtensionHarness } from '../../managed-extensions/agent-status/agent-status-extension-test-harness'
import { startAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { structuredAgentSettingGates } from '../../../runtime/agent-session/launch/structured-agent-setting-gates'
import {
  getPiAgentStatusExtensionSource,
  getPiChatRosterExtensionSource
} from '../../managed-extensions/agent-status/agent-status-extension-source'
import {
  complete,
  exitRunner,
  startAsync,
  startChild,
  startWorkflow,
  WORKFLOW
} from '../../managed-extensions/agent-status/agent-status-subagent-event-fixtures'
import { PI_RPC_AGENT } from '../../rpc-agent-definition'
import { piLaunchKey } from '../relay/pi-relay-launch'
import { buildPiRpcLaunch } from './rpc-launch'
import { piRpcLaunchPart } from './rpc-launch-resolution'

vi.mock('../../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: () => true
}))

const admission: AgentHookAdmission = { version: 3, phase: 'settled' }

function gates(
  workspaceDir: string,
  agentStatusHooksEnabled: boolean,
  agentHookAdmission?: AgentHookAdmission
) {
  return structuredAgentSettingGates(() => ({
    workspaceDir,
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: '',
    branchPrefixCustom: '',
    agentStatusHooksEnabled,
    agentHookAdmission
  }))
}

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
  const { piExtensionPolicy } = gates(root, agentStatusHooksEnabled, agentHookAdmission)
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

it.each(['clean', 'managed first', 'roster first', 'old managed first', 'old roster first'])(
  'delivers one live and completed row through reload and detached idle (%s)',
  async (order) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), 'pi-chat-'))
    const root = dir.path
    const { args, env } = buildPiRpcLaunch(await launch(root, false, admission))
    expect(env?.ORCA_STRUCTURED_SESSION).toBe('1')
    const file = join(root, 'data', 'pi-native-chat', 'orca-subagents.ts')
    expect(args.slice(-2)).toEqual(['--extension', file])
    const source = await readFile(file, 'utf8')
    const previous = order.startsWith('old')
    const sources = [source]
    if (previous) {
      sources.push(await previousManagedSource())
    } else if (order !== 'clean') {
      expect((await launch(root, true, admission)).rosterExtension).toBeUndefined()
      sources.push(
        await readFile(join(root, 'account', 'extensions', 'orca-agent-status.ts'), 'utf8')
      )
    }
    if (order.endsWith('managed first')) {
      sources.reverse()
    }
    const pi = rosterHarness(...sources)
    const work = new ProviderRelayOpenWork({})
    const { chat, evidence, ctx } = await captureRoster(pi, work)
    expectListeners(pi)
    startAsync(pi, 'a', 'research')
    await Promise.resolve()
    expect(chat.liveIds()).toEqual(['a'])
    expect(evidence).toMatchObject([{ type: 'live', child: { agentType: 'research' } }])
    expect(work.busy).toBe(true)
    if (!previous) {
      await pi.reloadPi()
      await pi.callHook('session_start', { reason: 'reload' }, ctx)
      expectListeners(pi)
    }
    await pi.reloadPi([source])
    await pi.callHook('session_start', { reason: 'reload' }, ctx)
    expectListeners(pi)
    complete(pi, 'a')
    await Promise.resolve()
    expect(evidence.at(-1)).toMatchObject({
      type: 'ended',
      handle: { id: 'a' },
      outcome: 'succeeded'
    })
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
    // An absent runId is read once per delivery and leaves the roster unchanged.
    let deliveries = 0
    pi.emitPiEvent(channel, {
      get runId() {
        deliveries++
        return undefined
      }
    })
    expect.soft(deliveries).toBe(1)
  }
}

async function previousManagedSource(): Promise<string> {
  // Pin the pre-roster generator so the compatibility case survives main advancing.
  const revision = '9bf6206475df72871b7ee478628e2d6dba042bc1'
  if (spawnSync('git', ['cat-file', '-e', revision]).status !== 0) {
    // Shallow checkouts still exercise a managed owner unaware of the fallback.
    return getPiAgentStatusExtensionSource().replace(
      /^ +(?:delete )?lifecycleState\.(?:shutdownOwner|detachFallback).*$/gm,
      ''
    )
  }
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
            contents: execFileSync('git', [
              'show',
              `${revision}:${relative(process.cwd(), path).replaceAll('\\', '/')}`
            ]),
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
  startChild(pi, 'a')
  expect(pi.rosterSizes()).toEqual([1, 1, 0])
  await pi.callHook('session_shutdown', { reason: 'reload' })
  complete(pi, 'a')
  expect(pi.rosterSizes()).toEqual([0, 0, 0])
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

it.each(['shutdown-exit', 'new-bus-complete', 'same-file-resume'])(
  'preserves managed child ownership across Pi registration replacement (%s)',
  async (scenario) => {
    for (const source of [getPiAgentStatusExtensionSource('pi'), fallback]) {
      const pi = rosterHarness(source)
      const { chat, ctx } = await captureRoster(pi)
      if (scenario === 'shutdown-exit') {
        startWorkflow(pi)
        startChild(pi, 'a')
      } else {
        startAsync(pi, 'a', 'research')
      }
      await Promise.resolve()
      expect(chat.liveIds()).toEqual(['a'])

      const resume = scenario === 'same-file-resume'
      if (resume) {
        await pi.replacePiSession('resume', 'a')
      } else if (scenario === 'shutdown-exit') {
        await pi.reloadPi(undefined, () => {
          exitRunner(pi, 'a')
          complete(pi, WORKFLOW)
        })
      } else {
        await pi.reloadPi()
        expect(pi.piEventListenerCount('subagent:async-complete')).toBe(1)
        complete(pi, 'a')
      }
      await pi.callHook('session_start', { reason: resume ? 'resume' : 'reload' }, ctx)
      await Promise.resolve()
      expect(chat.liveIds()).toEqual(resume ? ['a'] : [])
      expect(pi.rosterSizes()).toEqual(resume ? [1, 1, 0] : [0, 0, 0])
    }
  }
)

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
  const { piExtensionPolicy } = gates(root, true)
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
