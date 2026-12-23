import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import {
  resolveHiddenProbeCwdAsync,
  withHiddenProbeCwdRecovery
} from '../../../lib/hidden-probe-cwd'
import { spawnProcessOnWorkerThread } from '../../../worker-thread-child-process/worker-thread-child-process'
import {
  resolveCliCommandAsync,
  withCliRuntimeOnPathAsync
} from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// shortcut: Vibe's app-server protocol is versioned but undocumented for third parties; re-check on protocolVersion bumps.
const PROTOCOL_VERSION = 1
const TIMEOUT_MS = 20_000
const MAX_BUFFERED_CHARS = 1024 * 1024
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

export type MistralVibeAppServerRead =
  | { status: 'ok'; account: unknown }
  /** Vibe is missing or too old to answer `account/read`. */
  | { status: 'unsupported' }
  | { status: 'failed' }

class RpcError extends Error {
  constructor(readonly code: number | string) {
    super(`vibe-app-server error ${code}`)
  }
}

/** Read Vibe's account through its own app server, which holds the macOS Keychain grant for its sign-in. */
export async function readMistralVibeAccountViaAppServer(options: {
  vibeHome: string
  signal?: AbortSignal
}): Promise<MistralVibeAppServerRead> {
  // One deadline from discovery to the last reply, so a slow PATH lookup can't double the wait.
  const startedAt = Date.now()
  const deadline = abortSignalWithTimeout(options.signal, TIMEOUT_MS)
  try {
    // The lookups can't cancel a stalled filesystem call, so stop waiting for them at the deadline.
    const command = await waitForPromiseWithSignal(
      resolveCliCommandAsync('vibe-app-server', { signal: deadline }),
      deadline
    )
    if (deadline.aborted) {
      return { status: 'failed' }
    }
    const [cwd, runtimeEnv] = await Promise.all([
      waitForPromiseWithSignal(resolveHiddenProbeCwdAsync(), deadline),
      waitForPromiseWithSignal(
        withCliRuntimeOnPathAsync(command, process.env, { signal: deadline }),
        deadline
      )
    ])
    if (deadline.aborted) {
      return { status: 'failed' }
    }
    return await withHiddenProbeCwdRecovery(
      cwd,
      (probeCwd) =>
        exchangeWithAppServer({
          command,
          cwd: probeCwd,
          env: { ...runtimeEnv, ...BACKGROUND_PROBE_NO_INSTALL_ENV, VIBE_HOME: options.vibeHome },
          deadline,
          expiresAt: startedAt + TIMEOUT_MS
        }),
      { signal: deadline }
    )
  } catch (error) {
    return {
      status: error instanceof RpcError && error.code === 'ENOENT' ? 'unsupported' : 'failed'
    }
  }
}

/** One spawn and account read; throws only a spawn ENOENT, which may mean a vanished cwd. */
async function exchangeWithAppServer(args: {
  command: string
  cwd: string | undefined
  env: NodeJS.ProcessEnv
  deadline: AbortSignal
  expiresAt: number
}): Promise<MistralVibeAppServerRead> {
  const { deadline } = args
  const child = spawnProcessOnWorkerThread({
    program: args.command,
    args: ['--disable-external-monitoring'],
    cwd: args.cwd,
    env: args.env
  })
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (e: Error) => void }
  >()
  let nextId = 0
  let buffered = ''
  const failAll = (error: Error): void => {
    for (const waiter of pending.values()) {
      waiter.reject(error)
    }
    pending.clear()
  }
  child.stdout.on('data', (chunk: Buffer | string) => {
    buffered += chunk.toString()
    if (buffered.length > MAX_BUFFERED_CHARS) {
      buffered = ''
      failAll(new RpcError('output-limit'))
      return
    }
    let newline = buffered.indexOf('\n')
    while (newline !== -1) {
      const line = buffered.slice(0, newline).trim()
      buffered = buffered.slice(newline + 1)
      newline = buffered.indexOf('\n')
      let message: unknown
      try {
        message = line ? JSON.parse(line) : null
      } catch {
        continue
      }
      // Notifications and server-to-client requests carry no pending id; nothing here answers them.
      if (!isPlainRecord(message) || typeof message.id !== 'number' || 'method' in message) {
        continue
      }
      const waiter = pending.get(message.id)
      pending.delete(message.id)
      if (isPlainRecord(message.error)) {
        const code = message.error.code
        waiter?.reject(
          new RpcError(typeof code === 'number' || typeof code === 'string' ? code : 'error')
        )
      } else {
        waiter?.resolve(message.result)
      }
    }
  })
  child.stderr.on('data', () => {})
  child.on('error', (error: Error & { code?: string }) =>
    failAll(new RpcError(error.code === 'ENOENT' ? 'ENOENT' : 'spawn'))
  )
  child.on('close', () => failAll(new RpcError('closed')))
  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }
  const call = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (deadline.aborted) {
        reject(new RpcError('aborted'))
        return
      }
      const id = ++nextId
      pending.set(id, { resolve, reject })
      send({ id, method, params })
    })
  // A ref'd timer keeps the process alive for the reply; AbortSignal.timeout alone does not.
  const timer = setTimeout(
    () => failAll(new RpcError('timeout')),
    Math.max(0, args.expiresAt - Date.now())
  )
  const onAbort = (): void => failAll(new RpcError('aborted'))
  deadline.addEventListener('abort', onAbort, { once: true })
  try {
    const init = await call('initialize', {
      clientInfo: { name: 'orca', version: '1.0.0', entrypoint: 'programmatic' }
    })
    if (!isPlainRecord(init) || init.protocolVersion !== PROTOCOL_VERSION) {
      return { status: 'unsupported' }
    }
    send({ method: 'initialized', params: {} })
    // Ephemeral: no model turn, never saved or listed, no new-session telemetry.
    const started = await call('session/start', { kind: 'ephemeral' })
    const session =
      isPlainRecord(started) && isPlainRecord(started.state) ? started.state.session : null
    const sessionId = isPlainRecord(session) ? session.id : null
    if (typeof sessionId !== 'string') {
      return { status: 'failed' }
    }
    const read = await call('account/read', { sessionId })
    await call('session/stop', { sessionId }).catch(() => undefined)
    return isPlainRecord(read) ? { status: 'ok', account: read.account } : { status: 'failed' }
  } catch (error) {
    const code = error instanceof RpcError ? error.code : null
    if (code === 'ENOENT') {
      throw error
    }
    return code === METHOD_NOT_FOUND || code === INVALID_PARAMS
      ? { status: 'unsupported' }
      : { status: 'failed' }
  } finally {
    clearTimeout(timer)
    deadline.removeEventListener('abort', onAbort)
    failAll(new RpcError('closed'))
    void terminateCodexProbeChild(child)
  }
}
