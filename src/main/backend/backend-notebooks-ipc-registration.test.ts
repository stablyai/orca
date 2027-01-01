import { MessageChannel, type MessagePort } from 'node:worker_threads'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'

const { standInDir, standInScriptPath, realpathGate } = await vi.hoisted(async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir: getTmpdir } = await import('node:os')
  const { join: joinPath } = await import('node:path')
  const dir = mkdtempSync(joinPath(getTmpdir(), 'orca-standin-kernel-'))
  const scriptPath = joinPath(dir, 'standin-kernel.mjs')
  writeFileSync(
    scriptPath,
    [
      "import { createInterface } from 'node:readline'",
      "process.stdout.write(JSON.stringify({ type: 'ready' }) + '\\n')",
      'const rl = createInterface({ input: process.stdin })',
      "rl.on('line', (line) => {",
      '  const cmd = JSON.parse(line)',
      "  if (cmd.op !== 'execute') return",
      "  if (cmd.code === 'pid') {",
      "    process.stdout.write(JSON.stringify({ type: 'stream', content: { name: 'stdout', text: String(process.pid) } }) + '\\n')",
      "    process.stdout.write(JSON.stringify({ type: 'done', status: 'ok', execution_count: 1 }) + '\\n')",
      "  } else if (cmd.code.startsWith('burst:')) {",
      '    const count = Number(cmd.code.slice(6))',
      '    const out = []',
      '    for (let i = 0; i < count; i++) {',
      "      out.push(JSON.stringify({ type: 'stream', content: { name: 'stdout', text: 'line ' + i + '\\n' } }) + '\\n')",
      '    }',
      "    out.push(JSON.stringify({ type: 'done', status: 'ok', execution_count: 1 }) + '\\n')",
      "    process.stdout.write(out.join(''))",
      '  }',
      '})',
      "rl.on('close', () => process.exit(0))"
    ].join('\n'),
    'utf8'
  )
  return {
    standInDir: dir,
    standInScriptPath: scriptPath,
    realpathGate: { holdPath: '', entered: () => {}, release: () => {} }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return {
    ...actual,
    realpath: async (path: Parameters<typeof fs.realpath>[0]) => {
      const resolved = await actual.realpath(path)
      if (realpathGate.holdPath && String(path) === realpathGate.holdPath) {
        realpathGate.holdPath = ''
        realpathGate.entered()
        await new Promise<void>((resolve) => {
          realpathGate.release = resolve
        })
      }
      return resolved
    }
  }
})

vi.mock('electron', () => {
  throw new Error('Backend notebook handlers loaded Electron')
})
vi.mock('../../../resources/notebook/kernel-bridge.py?asset&asarUnpack', () => ({
  default: standInScriptPath
}))

import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  type BackendCoreIpcHostSendChannel
} from '#shared/backend/backend-runtime-contract'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { installRealWorkerThreadChildProcesses } from '../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendNotebookIpcHandlers } from './backend-notebook-ipc-registration'

installRealWorkerThreadChildProcesses()

const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (m) => port.postMessage(m),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

afterAll(async () => {
  await fs.rm(standInDir, { recursive: true, force: true })
})

it('delivers burst notebook output in order without dropping frames and stops kernels on backend dispose', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'orca-nb-burst-')))
  const repoDir = join(dir, 'repo')
  await fs.mkdir(repoDir, { recursive: true })
  const nbPath = join(repoDir, 'work.ipynb')
  await fs.writeFile(nbPath, '{}', 'utf8')
  testState.dir = dir
  const store = createStore()
  store.addRepo(makeRepo({ id: 'nb', path: repoDir }))

  const { port1, port2 } = new MessageChannel()
  const KernelFrameEventSchema = z.object({
    kernelId: z.literal('kernel'),
    frame: z.union([
      z.object({
        type: z.literal('stream'),
        content: z.object({ name: z.string(), text: z.string() })
      }),
      z.object({
        type: z.literal('done'),
        status: z.string(),
        execution_count: z.number().nullable()
      })
    ])
  })
  const framesBySender = new Map<number | null, z.infer<typeof KernelFrameEventSchema>[]>()
  const isSend = (ch: string): ch is BackendCoreIpcHostSendChannel =>
    BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((x) => x === ch)
  let backendRpc!: BackendPortRpc
  const sig = () => new AbortController().signal
  let inFlight = 0
  let peakInFlight = 0

  const coreHost = createBackendCoreIpcHost({
    sendToRenderer: (senderId, channel, args) => {
      if (!isSend(channel)) {
        return undefined
      }
      inFlight += 1
      peakInFlight = Math.max(peakInFlight, inFlight)
      return backendRpc
        .call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, { op: 'send', senderId, channel, args }, sig())
        .then(() => {})
        .catch(() => {})
        .finally(() => {
          inFlight -= 1
        })
    }
  })
  const disposeNotebooks = registerBackendNotebookIpcHandlers({
    registrar: coreHost.registrar,
    store
  })
  backendRpc = new BackendPortRpc(
    wrapPort(port2),
    'be-nb',
    async (method, params, s) => {
      expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD)
      return coreHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), s)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const mainRpc = new BackendPortRpc(
    wrapPort(port1),
    'main-nb',
    async (_method, params) => {
      const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
      if (parsed.op === 'send' && parsed.channel === 'notebook:kernelFrame') {
        const list = framesBySender.get(parsed.senderId) ?? []
        list.push(KernelFrameEventSchema.parse(parsed.args[0]))
        framesBySender.set(parsed.senderId, list)
      }
      return null
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  cleanup = async () => {
    await disposeNotebooks()
    coreHost.dispose()
    mainRpc.close()
    backendRpc.close()
    await closeTestStores()
    await fs.rm(dir, { recursive: true, force: true })
  }

  const invoke = (channel: string, senderId: number, args: unknown[]) =>
    mainRpc.call(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, { channel, args, senderId }, sig())

  expect(
    await invoke('notebook:startKernel', 201, [
      { kernelId: 'kernel', filePath: nbPath, python: process.execPath }
    ])
  ).toEqual({ status: 'ready' })
  await invoke('notebook:execute', 201, [{ kernelId: 'kernel', code: 'pid' }])
  let kernelPid = 0
  await vi.waitFor(() => {
    const first = framesBySender.get(201)?.find((e) => e.frame.type === 'stream')
    expect(first).toBeDefined()
    kernelPid = Number(first?.frame.type === 'stream' ? first.frame.content.text : 0)
    // A late `done` from this run would pass for the burst's.
    expect(framesBySender.get(201)?.at(-1)?.frame.type).toBe('done')
  })
  expect(isPidAlive(kernelPid)).toBe(true)

  framesBySender.get(201)!.length = 0
  // Exceeds BACKEND_RUNTIME_RPC_LIMITS.maxWaiting so unserialized pushes drop frames.
  const lineCount = (BACKEND_RUNTIME_RPC_LIMITS.maxWaiting ?? 256) + 400
  await invoke('notebook:execute', 201, [{ kernelId: 'kernel', code: `burst:${lineCount}` }])
  await vi.waitFor(
    () => expect(framesBySender.get(201)?.some((e) => e.frame.type === 'done')).toBe(true),
    { timeout: 15_000 }
  )

  const frames = framesBySender.get(201) ?? []
  expect(frames).toHaveLength(lineCount + 1)
  expect(frames[0]?.frame).toEqual({
    type: 'stream',
    content: { name: 'stdout', text: 'line 0\n' }
  })
  expect(frames[lineCount - 1]?.frame).toEqual({
    type: 'stream',
    content: { name: 'stdout', text: `line ${lineCount - 1}\n` }
  })
  expect(frames[lineCount]?.frame).toEqual({ type: 'done', status: 'ok', execution_count: 1 })
  expect(peakInFlight).toBeLessThanOrEqual(1)

  await disposeNotebooks()
  expect(isPidAlive(kernelPid)).toBe(false)
})

it('does not create a kernel when disposal begins while startKernel resolves its path', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'orca-nb-dispose-race-')))
  const repoDir = join(dir, 'repo')
  await fs.mkdir(repoDir, { recursive: true })
  const nbPath = join(repoDir, 'race.ipynb')
  await fs.writeFile(nbPath, '{}', 'utf8')
  testState.dir = dir
  const store = createStore()
  store.addRepo(makeRepo({ id: 'nb-race', path: repoDir }))

  const coreHost = createBackendCoreIpcHost()
  const disposeNotebooks = registerBackendNotebookIpcHandlers({
    registrar: coreHost.registrar,
    store
  })
  cleanup = async () => {
    realpathGate.holdPath = ''
    realpathGate.release()
    await disposeNotebooks()
    coreHost.dispose()
    await closeTestStores()
    await fs.rm(dir, { recursive: true, force: true })
  }

  let enteredResolve!: () => void
  const entered = new Promise<void>((resolve) => {
    enteredResolve = resolve
  })
  realpathGate.holdPath = nbPath
  realpathGate.entered = enteredResolve

  const startPromise = coreHost.invoke(
    {
      channel: 'notebook:startKernel',
      senderId: 202,
      args: [{ kernelId: 'kernel', filePath: nbPath, python: process.execPath }]
    },
    new AbortController().signal
  )
  await entered
  await disposeNotebooks()
  realpathGate.release()

  expect(await startPromise).toEqual({
    status: 'failed',
    detail: 'The notebook closed before its kernel started.'
  })
})
