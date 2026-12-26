import { launchProcessSpecOnWindowsWorker } from '../git/command-runner/process-capture/process-spec-worker-launch'
import { buildLocalPreflightEnv } from '../preflight/preflight-local-env'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import { setDefaultWindowsTaskkillLauncher } from '@orca/process-host/windows-tree-kill'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import {
  setWindowsDiscovery,
  windowsDiscovery
} from '../worker-thread-child-process/windows-discovery'
import { createAcpAgentConnection } from '../acp/process/acp-agent-connection'
import {
  grokUpdateCheckRelease,
  invalidateGrokUpdateChecks
} from '../agent-cli-update/grok-update-check'
import { invalidateMiseTools, miseShimTarget } from '../agent-cli-update/agent-cli-mise-tool'
import { initializeAntigravityAcp } from '../antigravity/acp/antigravity-acp-runtime-probe'
import { AgentModelCatalogProbeError } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import * as windowsTreeKill from '../pty/process-retirement/windows-process-tree-kill'
import { terminateProviderProcessTree } from '../provider-process/provider-process-teardown'
import { runWindowsAntigravityProbe } from '../rate-limits/providers/antigravity/antigravity-usage-windows'
import {
  queryWindowsDiscovery,
  spawnProcessOnWorkerThread
} from '../worker-thread-child-process/worker-thread-child-process'
import { wrapWorkerThreadChildAsPipedChildProcess } from '../worker-thread-child-process/worker-thread-piped-child'
import type * as protocol from '../worker-thread-child-process/worker-thread-child-process-protocol'
import * as registry from '../pty/environment/windows-environment-path'
import { installMainProcessLaunchers } from './main-process-launchers'
import { captureLoginShellEnvironment as loginEnv } from '../shell-environment/login-shell-environment'
import * as shellPath from '../shell-environment/hydrate-shell-path'
import { createWindowsShellPathHydration } from '../shell-environment/windows-shell-path-hydration'

vi.mock('../worker-threads/worker-thread-spawn', () => ({ spawnWorkerThread: () => transport }))

const platform = process.platform
const program = 'C:\\tools\\probe.exe'
const messages: protocol.WorkerThreadChildRequest[] = []
const launches = () => messages.filter((m) => m.type === 'spawn')
const tick = () => vi.advanceTimersByTimeAsync(0)
const transport = Object.assign(new EventEmitter(), {
  postMessage: (event: protocol.WorkerThreadChildRequest) => messages.push(event),
  unref: () => {},
  terminate: async () => 0
})
function send(event: protocol.WorkerThreadServerEvent): void {
  transport.emit('message', event)
}
function latest<T extends protocol.WorkerThreadChildRequest['type']>(type: T) {
  const message = messages.findLast(
    (item): item is Extract<protocol.WorkerThreadChildRequest, { type: T }> => item.type === type
  )
  assert.isDefined(message)
  return message
}
const loginOutput = (value: string) =>
  `__ORCA_LOGIN_SHELL_ENV_START__{"V":"${value}"}__ORCA_LOGIN_SHELL_ENV_END__`
const pathOutput = (path: string) => `__ORCA_SHELL_PATH__${path}__ORCA_SHELL_PATH__`
function close(id: number, stdout = ''): void {
  if (stdout) {
    send({ type: 'stdout', id, chunk: Buffer.from(stdout) })
  }
  send({ type: 'close', id, code: 0, signal: null })
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '0')
  installMainProcessLaunchers()
  messages.length = 0
})
afterEach(() => {
  send({ type: 'ready' })
  transport.emit('exit', 1)
  setWindowsDiscovery()
  setDefaultWindowsTaskkillLauncher(null)
  setSyncSpawnBoundary()
  registry.invalidatePersistedWindowsPathCache()
  shellPath._resetHydrateShellPathCache()
  invalidateGrokUpdateChecks()
  invalidateMiseTools()
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('charges cold start against the deadline and withdraws a launch with no pid', async () => {
  const read = readAgentCliVersion({ program, timeoutMs: 500 })
  await vi.advanceTimersByTimeAsync(400)
  expect(messages).toEqual([])
  send({ type: 'ready' })
  await vi.advanceTimersByTimeAsync(100)
  const { id, spec } = latest('spawn')
  expect(spec.args).toEqual(['--version'])
  expect(latest('cancel-spawn').id).toBe(id)
  close(id)
  expect(await read).toEqual({ version: null })
})

it('keeps a null deadline until abort and never launches after a cold timeout', async () => {
  const abort = new AbortController()
  const operation = { signal: abort.signal }
  const waiting = readAgentCliVersion({ program, timeoutMs: null, operation })
  const timeout = readAgentCliVersion({ program, timeoutMs: 40 })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await timeout).toEqual({ version: null })
  abort.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  send({ type: 'ready' })
  expect(messages).toEqual([])
})

it('keeps an unavailable worker distinct from proven absence without a local retry', async () => {
  const read = readAgentCliVersion({ program })
  await tick()
  send({ type: 'ready' })
  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  await expect(queryWindowsDiscovery({ kind: 'registry' })).rejects.toThrow()
  expect(await read).toEqual({ version: null })
  expect(messages).toEqual([])
  const git = { program: 'git.exe', args: ['status'] }
  for (const flag of ['1', '0']) {
    vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', flag)
    expect(launchProcessSpecOnWindowsWorker(git, undefined, () => {})).toBeTruthy()
    expect(latest('spawn').spec.program).toBe('git.exe')
    close(latest('spawn').id)
  }
})

it('rejects lost replies and recovers after a worker dies mid-probe', async () => {
  const lost = queryWindowsDiscovery({ kind: 'registry' })
  send({ type: 'ready' })
  const read = readAgentCliVersion({ program })
  await tick()
  expect(latest('spawn').spec.program).toBe(program)
  transport.emit('exit', 1)
  await expect(lost).rejects.toThrow()
  expect(await read).toEqual({ version: null })
  const next = readAgentCliVersion({ program })
  await tick()
  send({ type: 'ready' })
  await tick()
  const error = { message: 'missing', code: 'ENOENT', syscall: 'spawn probe.exe' }
  send({ type: 'spawn-error', id: latest('spawn').id, error })
  expect(await next).toEqual({ version: null, started: false })
})

it('expires a missed discovery reply without committing it to the next read', async () => {
  const lost = queryWindowsDiscovery({ kind: 'registry' })
  const id = latest('discover').id
  const expired = expect(lost).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(10_000)
  await expired
  expect(latest('cancel-discover').id).toBe(id)
  const next = queryWindowsDiscovery({ kind: 'registry' })
  send({ type: 'discovered', id })
  send({ type: 'discovered', id: latest('discover').id, result: { kind: 'registry', reads: [] } })
  expect(await next).toEqual({ kind: 'registry', reads: [] })
})

it('keeps the previous machine hive when only the user hive is readable', async () => {
  registry.invalidatePersistedWindowsPathCache()
  const first = buildLocalPreflightEnv([])
  const cold = await buildLocalPreflightEnv([], { useCachedWindowsPathOnly: true })
  expect(cold?.PATH).not.toContain('C:\\new-tool')
  expect(registry.readPersistedWindowsPathSegments()).toEqual([])
  const read = registry.readPersistedWindowsPathSegmentsAsync()
  function reply(machine: string | null, user: string): void {
    const { id, query } = latest('discover')
    expect(query.kind).toBe('registry')
    const hive = (value: string | null) => ({ failed: !value, segments: value ? [value] : [] })
    const reads = [hive(machine), hive(user)]
    send({ type: 'discovered', id, result: { kind: 'registry', reads } })
  }
  expect(messages.filter((m) => m.type === 'discover')).toHaveLength(1)
  reply('machine', 'C:\\new-tool')
  expect((await first)?.PATH).toContain('C:\\new-tool')
  expect(await read).toEqual(['machine', 'C:\\new-tool'])
  const refresh = registry.readPersistedWindowsPathSegmentsAsync({ forceRefresh: true })
  reply(null, 'new')
  expect(await refresh).toEqual(['machine', 'new'])
})

function replyShell(shell: string, id = latest('discover').id, gitBashPath: string | null = null) {
  send({ type: 'discovered', id, result: { kind: 'shell', shell, gitBashPath, fallback: null } })
}
function hydrationOwner() {
  const merge = vi.fn((segments: string[]) => segments)
  const owner = createWindowsShellPathHydration({ merge })
  return { owner, merged: merge.mock.calls }
}
it('gates probes on selection alone and drops a late configuration', async () => {
  const { merged, owner } = hydrationOwner()
  owner.configure('git-bash')
  const old = latest('discover').id
  const login = loginEnv()
  const path = owner.hydrate('pwsh.exe')
  expect((await loginEnv({ cachedOnly: true })).status).toBe('fallback')
  expect(messages.map((m) => m.type)).toEqual(['discover', 'cancel-discover', 'discover'])
  replyShell('C:\\new\\pwsh.exe')
  await tick()
  replyShell('git-bash', old, 'old')
  const spawned = launches()
  expect(spawned).toHaveLength(2)
  for (const { id, spec } of spawned) {
    expect(spec.program).toBe('C:\\new\\pwsh.exe')
    expect(spec.env?.ORCA_SHELL_PATH_PROBE).toBe('1')
    const pathProbe = spec.args.join(' ').includes('__ORCA_SHELL_PATH__')
    close(id, pathProbe ? pathOutput('new') : loginOutput('1'))
  }
  await path
  expect((await login).env.V).toBe('1')
  expect(merged.flat()).toEqual([['new']])
  expect(shellPath.resolveProfileLoadingShell()).toBe('C:\\new\\pwsh.exe')
})

it('discards both captures if the configured shell changes while they run', async () => {
  const { merged, owner } = hydrationOwner()
  const path = owner.hydrate('pwsh.exe')
  replyShell('C:\\old\\pwsh.exe')
  const login = loginEnv()
  await tick()
  const running = launches()
  expect(running).toHaveLength(2)
  owner.configure('cmd.exe')
  replyShell('cmd.exe')
  await owner.whenReady()
  for (const { id } of running) {
    close(id, pathOutput('old') + loginOutput('old'))
  }
  await path
  expect((await login).status).toBe('fallback')
  expect(merged).toEqual([])
})

it('drops the old shell when a switch fails, then loads the new one without being asked', async () => {
  const marked = () => {
    const path = Object.entries(process.env).find(([name]) => name.toLowerCase() === 'path')?.[1]
    return ['old-tool', 'new-tool'].filter((name) => path?.includes(name))
  }
  const owner = createWindowsShellPathHydration()
  const first = owner.hydrate('pwsh.exe')
  replyShell('C:\\old\\pwsh.exe')
  await tick()
  close(latest('spawn').id, pathOutput('old-tool'))
  await first
  expect(marked()).toEqual(['old-tool'])

  const failed = owner.hydrate('git-bash')
  transport.emit('exit', 1)
  await failed
  expect(marked()).toEqual([])
  expect(shellPath.resolveProfileLoadingShell()).toBeNull()

  await vi.advanceTimersByTimeAsync(1_000)
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe'
  replyShell('git-bash', undefined, bash)
  await tick()
  expect(latest('spawn').spec.program).toBe(bash)
  close(latest('spawn').id, pathOutput('new-tool'))
  await owner.whenReady()
  expect(marked()).toEqual(['new-tool'])

  const cmd = owner.hydrate('cmd.exe')
  await cmd
  expect(marked()).toEqual([])
})

it('withdraws slow shell captures and backs off only timed-out login fallbacks', async () => {
  const options = { shellOverride: 'C:\\slow\\pwsh.exe', refreshAfterMs: 10_000 }
  const first = loginEnv(options)
  const id = latest('spawn').id
  send({ type: 'spawn', id, pid: 42 })
  await vi.advanceTimersByTimeAsync(5000)
  expect((await first).status).toBe('fallback')
  expect(latest('kill')).toMatchObject({ id, signal: 'SIGKILL' })
  close(id)
  await vi.advanceTimersByTimeAsync(54_999)
  await loginEnv(options)
  expect(latest('spawn').id).toBe(id)
  await vi.advanceTimersByTimeAsync(1)
  await loginEnv(options)
  expect(latest('spawn').id).not.toBe(id)
  close(latest('spawn').id)
  const path = shellPath.hydrateShellPath({ shellOverride: options.shellOverride })
  await tick()
  send({ type: 'spawn', id: latest('spawn').id, pid: 43 })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await path).toMatchObject({ failureReason: 'timeout' })
  expect(latest('kill').id).toBe(latest('spawn').id)
  close(latest('spawn').id)
})

it('retries the preferred shell after congestion before either spawn acknowledgement', async () => {
  const preferred = 'C:\\queued\\pwsh.exe'
  shellPath.configureWindowsShellPathHydration(preferred, null, 'powershell.exe')
  const read = () => Promise.all([loginEnv({ keepCaptured: true }), shellPath.hydrateShellPath()])
  const first = read()
  await vi.advanceTimersByTimeAsync(10000)
  expect(messages.filter((m) => m.type === 'cancel-spawn')).toHaveLength(2)
  expect((await first)[0].status).toBe('fallback')
  const next = read()
  await tick()
  const spawned = launches()
  expect(spawned.map((m) => m.spec.program)).toEqual(Array(4).fill(preferred))
  for (const { id } of spawned) {
    close(id, pathOutput('bin') + loginOutput('1'))
  }
  expect((await next)[0].status).toBe('captured')
})

it('decodes split multi-byte UTF-8 PATH bytes across worker stdout chunks', async () => {
  const payload = Buffer.from(pathOutput('C:\\Users\\café\\bin;C:\\tools\\bin'), 'utf8')
  const splitAt = payload.indexOf(0xc3) + 1
  const read = shellPath.hydrateShellPath({ shellOverride: 'C:\\tools\\pwsh.exe' })
  await tick()
  const { id } = latest('spawn')
  send({ type: 'stdout', id, chunk: payload.subarray(0, splitAt) })
  send({ type: 'stdout', id, chunk: payload.subarray(splitAt) })
  send({ type: 'close', id, code: 0, signal: null })
  expect(await read).toEqual({
    ok: true,
    segments: ['C:\\Users\\café\\bin', 'C:\\tools\\bin'],
    failureReason: 'none'
  })
})

it('forwards tail capture through windowsDiscovery.runVersion without discarding output', async () => {
  const read = windowsDiscovery!.runVersion(
    { program, args: ['update', '--check', '--json'], maxOutputBytes: 64 },
    'tail'
  )
  await tick()
  send({ type: 'ready' })
  await tick()
  const { id } = latest('spawn')
  const noise = `${'x'.repeat(80)}\n`
  const tailLine = '{"latestVersion":"2.0.5"}\n'
  send({ type: 'stdout', id, chunk: Buffer.from(noise) })
  send({ type: 'stdout', id, chunk: Buffer.from(tailLine) })
  send({ type: 'close', id, code: 0, signal: null })
  const result = await read
  expect(messages.some((m) => m.type === 'discard-output')).toBe(false)
  expect(result.stdout.endsWith(tailLine)).toBe(true)
  expect(result.stdoutTruncated).toBe(true)
})

it('routes grokUpdateCheckRelease through windowsDiscovery.runVersion with tail capture', async () => {
  vi.useRealTimers()
  const check = grokUpdateCheckRelease(
    {
      program: 'C:\\tools\\grok.exe',
      installed: '1.0.0',
      env: { USERPROFILE: 'C:\\nonexistent-orca-test-home' }
    },
    true,
    5_000
  )
  await vi.waitFor(() => {
    send({ type: 'ready' })
    expect(launches()).toHaveLength(1)
  })
  const { id, spec } = latest('spawn')
  expect(spec.program).toBe('C:\\tools\\grok.exe')
  expect(spec.args).toEqual(['update', '--check', '--json'])
  const noise = `${'x'.repeat(70_000)}\n`
  const answerLine = '{"latestVersion":"2.0.5"}\n'
  send({ type: 'stdout', id, chunk: Buffer.from(noise) })
  send({ type: 'stdout', id, chunk: Buffer.from(answerLine) })
  send({ type: 'close', id, code: 0, signal: null })
  expect(messages.some((m) => m.type === 'discard-output')).toBe(false)
  expect(await check).toEqual({ value: '2.0.5', fresh: true })
})

it('prepares piped ACP probes on the worker, charges cold start, and fails closed when disabled', async () => {
  const timedOut = expect(windowsDiscovery!.preparePipedProbe(500)).rejects.toThrow(
    /unavailable or deadline expired/
  )
  await vi.advanceTimersByTimeAsync(500)
  await timedOut
  send({ type: 'ready' })
  expect(messages).toEqual([])

  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '1')
  await expect(windowsDiscovery!.preparePipedProbe(500)).rejects.toThrow(
    /unavailable or deadline expired/
  )

  vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '0')
  const spawnImpl = await windowsDiscovery!.preparePipedProbe(5_000)
  const connection = createAcpAgentConnection(
    { command: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work', env: {}, envToDelete: [] },
    { clientInfo: { name: 'orca-test', version: '1.0.0' } },
    spawnImpl
  )
  const initPromise = connection.initialize()
  const { id, spec } = latest('spawn')
  expect(spec.program).toBe('C:\\tools\\agy.exe')
  expect(spec.args).toEqual(['acp'])
  send({ type: 'spawn', id, pid: 1001 })
  await tick()
  const writeReq = messages.find(
    (m): m is Extract<protocol.WorkerThreadChildRequest, { type: 'stdin-write' }> =>
      m.type === 'stdin-write' && m.id === id
  )
  assert.isDefined(writeReq)
  const sent: { id: number; method: string } = JSON.parse(
    typeof writeReq.data === 'string' ? writeReq.data : Buffer.from(writeReq.data).toString('utf8')
  )
  expect(sent.method).toBe('initialize')
  const reply = JSON.stringify({
    jsonrpc: '2.0',
    id: sent.id,
    result: { protocolVersion: 1, agentCapabilities: {} }
  })
  send({ type: 'stdout', id, chunk: Buffer.from(`${reply}\n`) })
  expect(await initPromise).toEqual({ protocolVersion: 1, agentCapabilities: {} })
  const closePromise = connection.close()
  send({ type: 'exit', id, code: 0, signal: null })
  send({ type: 'close', id, code: 0, signal: null })
  await closePromise

  const queued = spawnImpl({ program: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work' })
  const queuedId = latest('spawn').id
  expect(queued.kill('SIGKILL')).toBe(true)
  expect(latest('kill')).toMatchObject({ id: queuedId, signal: 'SIGKILL' })
  close(queuedId)
})

it('routes runWindowsAntigravityProbe --version through windowsDiscovery.runVersion', async () => {
  const probe = runWindowsAntigravityProbe({
    program: 'C:\\tools\\agy.exe',
    args: ['--version'],
    cwd: 'C:\\work'
  })
  await tick()
  send({ type: 'ready' })
  await tick()
  const { id, spec } = latest('spawn')
  expect(spec.program).toBe('C:\\tools\\agy.exe')
  expect(spec.args).toEqual(['--version'])
  close(id, '1.5.32\n')
  expect(await probe).toMatchObject({ code: 0, stdout: '1.5.32\n' })
})

it('preserves worker-readiness timeout as a failed miseShimTarget lookup and retries immediately', async () => {
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const dir = mkdtempSync(join(tmpdir(), 'orca-mise-timeout-'))
  try {
    const shim = join(dir, 'grok.exe')
    const mise = join(dir, 'mise.exe')
    const env = { USERPROFILE: dir, HOME: dir }
    const first = miseShimTarget(shim, mise, env)
    const firstFailure = expect(first).rejects.toThrow(/did not answer/)
    while (vi.getTimerCount() === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    await vi.advanceTimersByTimeAsync(5_000)
    await firstFailure
    expect(launches()).toHaveLength(0)

    const second = miseShimTarget(shim, mise, env)
    while (launches().length === 0) {
      send({ type: 'ready' })
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    const { id, spec } = latest('spawn')
    expect(spec.program).toBe(mise)
    expect(spec.args).toEqual(['which', 'grok'])
    const expectedTarget = join(dir, 'installs', 'grok.exe')
    close(id, `${expectedTarget}\n`)
    expect(await second).toBe(expectedTarget)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rejects an exhausted Antigravity probe deadline before preparing or spawning', async () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'orca-agy-budget-'))
  try {
    await expect(
      initializeAntigravityAcp(
        { command: 'C:\\tools\\agy.exe', args: ['acp'], env: {}, envToDelete: [] },
        0,
        { stateDirectory },
        async () => {}
      )
    ).rejects.toMatchObject({
      name: AgentModelCatalogProbeError.name,
      reason: 'timeout'
    })
    expect(messages).toEqual([])
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true })
  }
})

it('refuses numeric Windows PID tree termination after the worker abandons a piped child', async () => {
  const child = wrapWorkerThreadChildAsPipedChildProcess(
    spawnProcessOnWorkerThread({ program: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work' })
  )
  const { id } = latest('spawn')
  send({ type: 'spawn', id, pid: 4242 })
  expect(child.numericIdentityRetired).toBe(false)

  transport.emit('exit', 1)
  expect(child.numericIdentityRetired).toBe(true)

  const terminateWindowsTree = vi.fn(async () => true)
  const verdict = await terminateProviderProcessTree(child, {
    site: 'test-abandoned-worker-child',
    platform: 'win32',
    terminateWindowsTree
  })
  expect(verdict).toBe('unverifiable')
  expect(terminateWindowsTree).not.toHaveBeenCalled()
})

it('forwards onChildTerminated and waits for abandoned-root confirmation in windowsDiscovery.runVersion', async () => {
  assert.isDefined(windowsDiscovery)
  const preSpawnTerminated = vi.fn()
  const coldRun = windowsDiscovery.runVersion({
    program: 'C:\\tools\\grok.exe',
    args: ['sessions', 'list'],
    timeoutMs: 200,
    onChildTerminated: preSpawnTerminated
  })
  const coldOutcome = coldRun.then(
    () => 'resolved',
    (error: unknown) =>
      error instanceof Error && 'code' in error ? String(error.code) : String(error)
  )
  await vi.advanceTimersByTimeAsync(200)
  expect(await coldOutcome).toBe('ERR_ORCA_WORKER_UNAVAILABLE')
  expect(preSpawnTerminated).toHaveBeenCalledTimes(1)

  send({ type: 'ready' })
  await tick()
  const abandonedTerminated = vi.fn()
  const run = windowsDiscovery.runVersion({
    program: 'C:\\tools\\grok.exe',
    args: ['sessions', 'list'],
    timeoutMs: 5_000,
    onChildTerminated: abandonedTerminated
  })
  const runOutcome = run.then(
    () => 'resolved',
    (error: unknown) =>
      error instanceof Error && 'code' in error ? String(error.code) : String(error)
  )
  await tick()
  const { id } = latest('spawn')
  send({ type: 'spawn', id, pid: 999999 })

  transport.emit('exit', 1)
  expect(abandonedTerminated).not.toHaveBeenCalled()
  expect(await runOutcome).toBe('ERR_ORCA_WORKER_CHILD_ABANDONED')
  await vi.waitFor(() => expect(abandonedTerminated).toHaveBeenCalledTimes(1), { timeout: 2_000 })
})

it('binds Windows ACP piped-child teardown to the worker root instance and refuses stale or abandoned kills', async () => {
  const bareKill = vi.spyOn(windowsTreeKill, 'terminateWindowsProcessTree')
  const admitTreeKill = vi.fn(() => true)

  // 1. Live worker root with bound creation time dispatches worker-hosted taskkill with treeRoot.
  const liveChild = wrapWorkerThreadChildAsPipedChildProcess(
    spawnProcessOnWorkerThread({ program: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work' }),
    { admitTreeKill }
  )
  const liveId = latest('spawn').id
  send({ type: 'spawn', id: liveId, pid: 5151, creationTimeMs: 1_700_000_001_000 })
  const liveVerdict = terminateProviderProcessTree(liveChild, {
    site: 'test-acp-bound-live',
    platform: 'win32'
  })
  const liveKill = latest('spawn')
  expect(liveKill.spec.program).toMatch(/System32\\taskkill\.exe$/i)
  expect(liveKill.spec.args).toEqual(['/pid', '5151', '/T', '/F'])
  expect(liveKill.spec.treeRoot).toEqual({
    id: liveId,
    pid: 5151,
    creationTimeMs: 1_700_000_001_000
  })
  send({ type: 'close', id: liveKill.id, code: 0, signal: null })
  expect(await liveVerdict).toEqual({ tree: 'exited', killDelivered: true })
  expect(bareKill).not.toHaveBeenCalled()

  // 2. Worker rejects stale handle before main hears exit ('Tree root identity changed').
  const staleChild = wrapWorkerThreadChildAsPipedChildProcess(
    spawnProcessOnWorkerThread({ program: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work' }),
    { admitTreeKill }
  )
  const staleId = latest('spawn').id
  send({ type: 'spawn', id: staleId, pid: 5252, creationTimeMs: 1_700_000_002_000 })
  const staleVerdict = terminateProviderProcessTree(staleChild, {
    site: 'test-acp-bound-stale',
    platform: 'win32'
  })
  const staleKill = latest('spawn')
  send({
    type: 'spawn-error',
    id: staleKill.id,
    error: { message: 'Tree root identity changed' }
  })
  expect(await staleVerdict).toBe('unverifiable')
  expect(bareKill).not.toHaveBeenCalled()

  // 3. Worker dies mid-close grace while taskkill is in flight.
  const dyingChild = wrapWorkerThreadChildAsPipedChildProcess(
    spawnProcessOnWorkerThread({ program: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work' }),
    { admitTreeKill }
  )
  const dyingId = latest('spawn').id
  send({ type: 'spawn', id: dyingId, pid: 5353, creationTimeMs: 1_700_000_003_000 })
  const dyingVerdict = terminateProviderProcessTree(dyingChild, {
    site: 'test-acp-bound-abandoned',
    platform: 'win32'
  })
  transport.emit('exit', 1)
  expect(await dyingVerdict).toBe('unverifiable')
  expect(bareKill).not.toHaveBeenCalled()

  // 4. Admission guard refusal dispatches nothing and falls back nowhere.
  const spawnCountBeforeRefusal = launches().length
  const refusedChild = wrapWorkerThreadChildAsPipedChildProcess(
    spawnProcessOnWorkerThread({ program: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work' }),
    { admitTreeKill: () => false }
  )
  const refusedId = latest('spawn').id
  send({ type: 'spawn', id: refusedId, pid: 5454, creationTimeMs: 1_700_000_004_000 })
  const refusedVerdict = terminateProviderProcessTree(refusedChild, {
    site: 'test-acp-bound-refused',
    platform: 'win32'
  })
  expect(await refusedVerdict).toBe('unverifiable')
  expect(launches()).toHaveLength(spawnCountBeforeRefusal + 1)
  expect(bareKill).not.toHaveBeenCalled()
  bareKill.mockRestore()
})

it('treats worker exit after launching without spawn as unknown outcome for probes and refresh fences', async () => {
  assert.isDefined(windowsDiscovery)
  const piped = wrapWorkerThreadChildAsPipedChildProcess(
    spawnProcessOnWorkerThread({ program: 'C:\\tools\\agy.exe', args: ['acp'], cwd: 'C:\\work' })
  )
  const pipedId = latest('spawn').id
  const pipedEvents: string[] = []
  piped.on('error', (error: NodeJS.ErrnoException) => pipedEvents.push(error.code ?? 'error'))
  piped.on('exit', () => pipedEvents.push('exit'))
  piped.on('close', () => pipedEvents.push('close'))
  send({ type: 'launching', id: pipedId })

  let terminated = false
  const runPromise = windowsDiscovery.runVersion({
    program,
    args: ['sessions', 'list'],
    timeoutMs: 5_000,
    onChildTerminated: () => {
      terminated = true
    }
  })
  await tick()
  const runId = latest('spawn').id
  send({ type: 'launching', id: runId })
  transport.emit('exit', 1)

  await expect(runPromise).rejects.toMatchObject({ code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' })
  expect(terminated).toBe(false)
  expect(pipedEvents).toEqual(['ERR_ORCA_WORKER_CHILD_ABANDONED'])
  expect(piped.exitCode).toBeNull()
  expect(piped.signalCode).toBeNull()
})

it('resolves bare Windows CLIs in long-PATH tail directories while keeping child PATH bounded', async () => {
  vi.useRealTimers()
  const tailDir = await mkdtemp(join(tmpdir(), 'orca-win-tail-cli-'))
  try {
    const exe = join(tailDir, 'tail-agent.exe')
    const cmd = join(tailDir, 'tail-agent.cmd')
    const doubleExtCmd = join(tailDir, 'tail-agent.exe.cmd')
    await writeFile(exe, '')
    await writeFile(cmd, '')
    await writeFile(doubleExtCmd, '')
    const longPath = [
      ...Array.from(
        { length: 340 },
        (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`
      ),
      tailDir
    ].join(';')
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: longPath }
    delete env.Path

    const read = readAgentCliVersion({ program: 'tail-agent', cwd: tailDir, env })
    await vi.waitFor(() => {
      send({ type: 'ready' })
      expect(launches()).toHaveLength(1)
    })
    const { id, spec } = latest('spawn')
    expect(spec.program).toBe(exe)
    expect((spec.env?.PATH ?? '').length).toBeLessThanOrEqual(30_720)
    close(id, 'tail-agent 1.2.3\n')
    expect(await read).toEqual({ version: '1.2.3' })

    const explicitRead = readAgentCliVersion({ program: 'tail-agent.exe', cwd: tailDir, env })
    await vi.waitFor(() => {
      expect(launches()).toHaveLength(2)
    })
    const explicitLaunch = latest('spawn')
    expect(explicitLaunch.spec.program).toBe(exe)
    close(explicitLaunch.id, 'tail-agent 1.2.3\n')
    expect(await explicitRead).toEqual({ version: '1.2.3' })

    const planted = join(tailDir, 'planted.exe')
    await writeFile(planted, '')
    const relativePathEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `.;${Array.from({ length: 340 }, (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`).join(';')}`
    }
    delete relativePathEnv.Path
    expect(
      await readAgentCliVersion({ program: 'planted', cwd: tailDir, env: relativePathEnv })
    ).toEqual({ version: null, started: false })
    expect(launches()).toHaveLength(2)

    expect(
      await readAgentCliVersion({ program: 'definitely-missing-agent', cwd: tailDir, env })
    ).toEqual({ version: null, started: false })
    expect(launches()).toHaveLength(2)
  } finally {
    await rm(tailDir, { recursive: true, force: true })
  }
})
