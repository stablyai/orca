import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { createIncrementalNdjsonFramer } from '#shared/json-stream/main-process-ndjson-framer'
import {
  resolveExecutableCommandAsync,
  withCliRuntimeOnPathAsync
} from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { isPlainRecord } from '#shared/validation/plain-record'
import { terminateCodexProbeChild } from '../../../codex-cli/codex-probe-termination'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import {
  resolveHiddenProbeCwdAsync,
  withHiddenProbeCwdRecovery
} from '../../../lib/hidden-probe-cwd'
import {
  spawnProcessOnWorkerThread,
  type WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'

// Vibe reports 1 since 3.2.2 and nothing before; the protocol is undocumented, so re-check on a bump.
const PROTOCOL_VERSION = 1
const TIMEOUT_MS = 20_000
// A read is about 3 KB.
const MAX_OUTPUT_BYTES = 1024 * 1024
// Longer than Vibe's own 20 s limit on a token refresh.
const STOP_GRACE_MS = 25_000

const VIBE_PROBE_ENV = {
  ...BACKGROUND_PROBE_NO_INSTALL_ENV,
  // An organization's managed config can still add MCP servers, which a session starts.
  VIBE_ENABLE_MCP: 'false',
  VIBE_ENABLE_CONNECTORS: 'false',
  // Not the matching flag: Vibe before 3.2.4 exits on it.
  VIBE_DISABLE_EXTERNAL_MONITORING: '1'
} as const

export type MistralVibeAppServerRead =
  | { status: 'ok'; account: unknown }
  /** Vibe is missing or too old to report its protocol version. */
  | { status: 'unsupported' }
  /** Vibe found no sign-in it could read, e.g. after a denied Keychain dialog. */
  | { status: 'signed-out' }
  /** Vibe had not read its sign-in at the deadline, e.g. behind an open Keychain dialog. */
  | { status: 'sign-in-stalled' }
  | { status: 'failed' }

class VibeRpcError extends Error {
  constructor(readonly code: unknown) {
    super('vibe-app-server refused a request')
  }
}

/** Read Vibe's account through its own app server, which reads and refreshes its Keychain sign-in. */
export async function readMistralVibeAccountViaAppServer(
  signal?: AbortSignal
): Promise<MistralVibeAppServerRead> {
  // One deadline from discovery to the last reply; the lookups can't cancel a stalled filesystem call.
  const deadline = abortSignalWithTimeout(signal, TIMEOUT_MS)
  try {
    const program = await waitForPromiseWithSignal(
      resolveExecutableCommandAsync('vibe-app-server', { signal: deadline }),
      deadline
    )
    if (!program) {
      return { status: 'unsupported' }
    }
    const [cwd, env] = await waitForPromiseWithSignal(
      Promise.all([
        resolveHiddenProbeCwdAsync(),
        withCliRuntimeOnPathAsync(program, process.env, { signal: deadline })
      ]),
      deadline
    )
    return await withHiddenProbeCwdRecovery(
      cwd,
      (probeCwd = cwd) => readAccountOnce({ program, cwd: probeCwd, env, deadline, signal }),
      { signal: deadline }
    )
  } catch (error) {
    const signedOut = error instanceof VibeRpcError && error.code === 'unauthorized'
    return { status: signedOut ? 'signed-out' : 'failed' }
  }
}

async function readAccountOnce(args: {
  program: string
  cwd: string
  env: NodeJS.ProcessEnv
  deadline: AbortSignal
  signal?: AbortSignal
}): Promise<MistralVibeAppServerRead> {
  const { deadline } = args
  deadline.throwIfAborted()
  // The sign-in is in the Keychain, so a home of Orca's own keeps polls off the user's config, MCP
  // servers, hooks, caches and session store.
  const vibeHome = join(args.cwd, 'mistral-vibe-home')
  const child = spawnProcessOnWorkerThread({
    program: args.program,
    args: [],
    cwd: args.cwd,
    env: { ...args.env, ...VIBE_PROBE_ENV, VIBE_HOME: vibeHome }
  })
  const stopped = Promise.withResolvers<never>()
  // The request in flight reports the stop; without one there is nothing to tell.
  stopped.promise.catch(() => {})
  const replies = new Map<number, (reply: Record<string, unknown>) => void>()
  const decoder = new StringDecoder('utf8')
  const framer = createIncrementalNdjsonFramer(
    (record) => {
      // Vibe's own requests also carry an id; nothing here answers them.
      if (isPlainRecord(record) && typeof record.id === 'number' && !('method' in record)) {
        replies.get(record.id)?.(record)
      }
    },
    () => {}
  )
  let outputBytes = 0
  child.stdout.on('data', (chunk: Buffer) => {
    outputBytes += chunk.byteLength
    if (outputBytes > MAX_OUTPUT_BYTES) {
      stopped.reject(new Error('vibe-app-server sent too much output'))
    } else {
      framer.feed(decoder.write(chunk))
    }
  })
  child.discardOutput('stderr')
  child.on('error', (error: Error) => stopped.reject(error))
  child.on('close', () => stopped.reject(new Error('vibe-app-server exited')))
  const onDeadline = (): void => stopped.reject(new Error('vibe-app-server read stopped'))
  deadline.addEventListener('abort', onDeadline, { once: true })
  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }
  let nextId = 0
  let sessionId: string | null = null
  const request = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const id = ++nextId
    const reply = new Promise<Record<string, unknown>>((resolve) => replies.set(id, resolve))
    send({ id, method, params })
    const { error, result } = await Promise.race([reply, stopped.promise])
    if (error) {
      throw new VibeRpcError(isPlainRecord(error) ? error.code : undefined)
    }
    return result
  }
  try {
    const init = await request('initialize', {
      clientInfo: { name: 'orca', version: '1.0.0', entrypoint: 'programmatic' }
    })
    const protocolVersion = isPlainRecord(init) ? init.protocolVersion : undefined
    if (protocolVersion !== PROTOCOL_VERSION) {
      return { status: protocolVersion === undefined ? 'unsupported' : 'failed' }
    }
    send({ method: 'initialized', params: {} })
    // `account/read` needs a session. An ephemeral one runs no model turn or hooks and is never listed.
    const started = await request('session/start', { kind: 'ephemeral' })
    const session =
      isPlainRecord(started) && isPlainRecord(started.state) ? started.state.session : null
    // Also names a folder deleted below.
    if (!isPlainRecord(session) || typeof session.id !== 'string' || !/^[\w-]+$/.test(session.id)) {
      return { status: 'failed' }
    }
    sessionId = session.id
    const readAccount = async (): Promise<unknown> => {
      const read = await request('account/read', { sessionId })
      return isPlainRecord(read) ? read.account : null
    }
    let account = await readAccount()
    if (isPlainRecord(account) && account.status === 'ready' && account.budget == null) {
      // Vibe waits 2 s for billing and reports a slow reply like a plan without a budget, so ask again.
      account = await readAccount()
    }
    return { status: 'ok', account }
  } catch (error) {
    // Vibe waits for the Keychain in `session/start`, and since 3.2.4 for up to 15 s in `initialize` too.
    if (sessionId === null && deadline.aborted && !args.signal?.aborted) {
      return { status: 'sign-in-stalled' }
    }
    throw error
  } finally {
    deadline.removeEventListener('abort', onDeadline)
    child.discardOutput()
    void stopVibe(child)
      .then(async () => {
        if (sessionId !== null) {
          // Vibe leaves this folder behind for every session it opened.
          const leftover = join(vibeHome, 'logs/session/plugins/data', sessionId)
          await rm(leftover, { recursive: true, force: true })
        }
      })
      .catch(() => {})
  }
}

/** Closes stdin and waits first: SIGTERM drops a token refresh in progress, which signs the user out of Vibe. */
async function stopVibe(child: WorkerThreadChildProcess): Promise<void> {
  if (!child.closed) {
    const exited = Promise.withResolvers<void>()
    child.once('close', () => exited.resolve())
    child.stdin.end()
    const timer = setTimeout(exited.resolve, STOP_GRACE_MS)
    await exited.promise
    clearTimeout(timer)
  }
  await terminateCodexProbeChild(child)
}
