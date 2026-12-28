import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import {
  ASKPASS_CLIENT_SCRIPT,
  classifySystemSshAskpassPrompt,
  MAX_ASKPASS_REQUEST_BYTES,
  POSIX_ASKPASS_WRAPPER,
  supportsSystemSshAskpass
} from './system-ssh-askpass-prompt'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export {
  classifySystemSshAskpassPrompt,
  supportsSystemSshAskpass
} from './system-ssh-askpass-prompt'

const MAX_SYSTEM_SSH_ASKPASS_PROMPTS_PER_WINDOW = 8
const PROMPT_WINDOW_MS = 60_000
const MAX_ACTIVE_ASKPASS_SOCKETS = 16
const ASKPASS_PREAUTH_TIMEOUT_MS = 10_000

export type SystemSshAskpassProbeHooks = {
  onInteractionStart?: () => void
  onInteractionComplete?: () => void
}

export type SystemSshCredentialWait = {
  env: NodeJS.ProcessEnv
  elapsedMs: () => number
  dispose: () => void
}

export type SystemSshAskpassBridge = {
  env: NodeJS.ProcessEnv
  /** Each interactive channel accounts for its own requests, including time queued for the UI. */
  createCredentialWait: () => SystemSshCredentialWait
  /** Removed with this login's private bridge directory. */
  sessionKnownHostsFile: string
  /** The explicit answer, never a fingerprint inferred from successful authentication. */
  approvedFingerprintForHost: (name: string) => string | undefined
  /** Arm per-probe timeout hooks and reset probe cancellation/budget before spawning a probe. */
  beginProbe: (hooks?: SystemSshAskpassProbeHooks) => void
  /** Detach probe hooks once connected so subsequent commands keep askpass without touching settled timers. */
  markConnected: () => void
  wasCancelled: () => boolean
  dispose: () => Promise<void>
}

export type CreateSystemSshAskpassBridgeOptions = {
  fallbackHostDetail: string
  allowHostKeyConfirmation?: boolean
  requestCredential: (
    kind: SshCredentialKind,
    detail: string,
    echo: boolean,
    /** Aborts when the ssh that asked has gone, so nothing can use the answer. */
    abandoned: AbortSignal
  ) => Promise<string | null | undefined>
  onInteractionStart?: () => void
  onInteractionComplete?: () => void
  execPath?: string
  platform?: NodeJS.Platform
}

function tokensEqual(expected: Buffer, candidate: unknown): boolean {
  if (typeof candidate !== 'string') {
    return false
  }
  const actual = Buffer.from(candidate, 'utf8')
  return actual.length === expected.length && timingSafeEqual(expected, actual)
}

function authenticatedRequest(line: string, expectedToken: Buffer): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line)
    return isPlainRecord(value) && tokensEqual(expectedToken, value.token) ? value : null
  } catch {
    return null
  }
}

function createCredentialWait(
  env: NodeJS.ProcessEnv,
  waits: Map<string, (pending: boolean) => void>
): SystemSshCredentialWait {
  const id = randomUUID()
  let total = 0
  let start = 0
  let pending = 0
  waits.set(id, (waiting) => {
    // A jump and its destination can ask from the same child environment.
    // Count overlapping requests once, from admission through the last answer.
    if (waiting) {
      if (pending++ === 0) {
        start = performance.now()
      }
    } else if (--pending === 0) {
      total += performance.now() - start
    }
  })
  return {
    env: { ...env, ORCA_SSH_ASKPASS_OPERATION: id },
    elapsedMs: () => total + (pending ? performance.now() - start : 0),
    dispose: () => waits.delete(id)
  }
}

function writeJsonReply(
  socket: Socket,
  payload: { ok: true; value: string } | { ok: false }
): void {
  if (socket.destroyed) {
    return
  }
  socket.end(`${JSON.stringify(payload)}\n`)
}

/** Ephemeral loopback SSH_ASKPASS bridge so POSIX system OpenSSH can prompt through Orca's credential UI. */
export async function createSystemSshAskpassBridge(
  options: CreateSystemSshAskpassBridgeOptions
): Promise<SystemSshAskpassBridge | null> {
  const platform = options.platform ?? process.platform
  if (!supportsSystemSshAskpass(platform)) {
    return null
  }
  const execPath = options.execPath ?? process.execPath
  const tempDir = await mkdtemp(join(tmpdir(), 'orca-ssh-askpass-'))
  const cleanupFiles = (): Promise<void> =>
    rm(tempDir, { recursive: true, force: true }).catch(() => undefined)

  const clientScriptPath = join(tempDir, 'askpass-client.cjs')
  const wrapperPath = join(tempDir, 'askpass.sh')
  try {
    await chmod(tempDir, 0o700)
    await writeFile(clientScriptPath, ASKPASS_CLIENT_SCRIPT, { encoding: 'utf8', mode: 0o600 })
    await writeFile(wrapperPath, POSIX_ASKPASS_WRAPPER, { encoding: 'utf8', mode: 0o700 })
    await chmod(clientScriptPath, 0o600)
    await chmod(wrapperPath, 0o700)
  } catch (err) {
    await cleanupFiles()
    throw err
  }

  const token = randomBytes(32).toString('hex')
  const expectedToken = Buffer.from(token, 'utf8')
  const activeSockets = new Set<Socket>()
  let inProbe = true
  // Jump hosts can use the same bridge; their approvals must never enroll the target.
  const approvals = new Map<string, string>()
  let probeHooks: SystemSshAskpassProbeHooks = {
    onInteractionStart: options.onInteractionStart,
    onInteractionComplete: options.onInteractionComplete
  }
  let probePromptCount = 0
  let recentPromptTimestamps: number[] = []
  let cancelled = false
  let disposed = false
  let disposePromise: Promise<void> | null = null
  let promptQueue: Promise<void> = Promise.resolve()
  const waits = new Map<string, (pending: boolean) => void>()

  const admitPromptBudget = (): boolean => {
    if (cancelled) {
      return false
    }
    if (inProbe) {
      if (probePromptCount >= MAX_SYSTEM_SSH_ASKPASS_PROMPTS_PER_WINDOW) {
        return false
      }
      probePromptCount += 1
      return true
    }
    const now = Date.now()
    recentPromptTimestamps = recentPromptTimestamps.filter((ts) => now - ts < PROMPT_WINDOW_MS)
    if (recentPromptTimestamps.length >= MAX_SYSTEM_SSH_ASKPASS_PROMPTS_PER_WINDOW) {
      return false
    }
    recentPromptTimestamps.push(now)
    return true
  }

  const handleRequest = async (
    socket: Socket,
    parsed: Record<string, unknown>,
    abandoned: AbortSignal
  ): Promise<void> => {
    // Its command may have ended while this request waited behind another prompt.
    if (abandoned.aborted) {
      return
    }
    const prompt = typeof parsed.prompt === 'string' ? parsed.prompt : ''
    const promptType = typeof parsed.promptType === 'string' ? parsed.promptType : ''
    const classification = classifySystemSshAskpassPrompt(
      prompt,
      promptType,
      options.fallbackHostDetail,
      inProbe && options.allowHostKeyConfirmation
    )
    if (classification.action === 'refuse') {
      writeJsonReply(socket, { ok: false })
      return
    }
    if (classification.action === 'notify-presence') {
      if (disposed || cancelled) {
        writeJsonReply(socket, { ok: false })
        return
      }
      probeHooks.onInteractionStart?.()
      writeJsonReply(socket, { ok: true, value: '' })
      return
    }
    if (disposed || !admitPromptBudget()) {
      writeJsonReply(socket, { ok: false })
      return
    }
    probeHooks.onInteractionStart?.()
    let answer: string | null | undefined
    try {
      answer = await options.requestCredential(
        classification.kind,
        classification.detail,
        classification.echo,
        abandoned
      )
    } catch {
      writeJsonReply(socket, { ok: false })
      return
    }
    if (disposed || abandoned.aborted) {
      writeJsonReply(socket, { ok: false })
      return
    }
    if (answer === null) {
      cancelled = true
      writeJsonReply(socket, { ok: false })
      return
    }
    if (answer === undefined) {
      writeJsonReply(socket, { ok: false })
      return
    }
    probeHooks.onInteractionComplete?.()
    if (classification.hostKey) {
      // Bind an explicit yes to the fingerprint the user saw. Never forward free text as consent.
      const { name, fingerprint } = classification.hostKey
      const approved = inProbe && (answer === 'yes' || answer === fingerprint)
      if (approved) {
        approvals.set(name, fingerprint)
      }
      writeJsonReply(socket, { ok: true, value: approved ? fingerprint : 'no' })
      return
    }
    // Strip newlines: OpenSSH reads one line per askpass invocation.
    writeJsonReply(socket, { ok: true, value: answer.replace(/[\r\n]+/g, '') })
  }

  const server: Server = createServer((socket) => {
    if (disposed || activeSockets.size >= MAX_ACTIVE_ASKPASS_SOCKETS) {
      socket.destroy()
      return
    }
    activeSockets.add(socket)
    const abandonment = new AbortController()
    socket.setTimeout(ASKPASS_PREAUTH_TIMEOUT_MS, () => socket.destroy())
    socket.on('close', () => {
      activeSockets.delete(socket)
      abandonment.abort()
    })
    socket.on('error', () => activeSockets.delete(socket))

    let buffer = ''
    let received = false
    const onData = (chunk: Buffer): void => {
      if (received) {
        return
      }
      buffer += chunk.toString('utf8')
      if (Buffer.byteLength(buffer, 'utf8') > MAX_ASKPASS_REQUEST_BYTES) {
        socket.destroy()
        return
      }
      const newlineIndex = buffer.indexOf('\n')
      if (newlineIndex === -1) {
        return
      }
      received = true
      socket.setTimeout(0)
      socket.off('data', onData)
      const request = authenticatedRequest(buffer.slice(0, newlineIndex), expectedToken)
      if (!request) {
        socket.destroy()
        return
      }
      const id = typeof request.operation === 'string' ? request.operation : undefined
      const wait = id ? waits.get(id) : undefined
      if (id && !wait) {
        socket.destroy()
        return
      }
      wait?.(true)
      promptQueue = promptQueue
        .then(() => {
          if (id && !waits.has(id)) {
            socket.destroy()
            return
          }
          return handleRequest(socket, request, abandonment.signal)
        })
        .catch(() => writeJsonReply(socket, { ok: false }))
        .finally(() => wait?.(false))
    }
    socket.on('data', onData)
  })

  let port: number
  try {
    port = await new Promise<number>((resolve, reject) => {
      const onError = (err: Error): void => reject(err)
      server.once('error', onError)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', onError)
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('Failed to bind SSH askpass loopback server'))
          return
        }
        resolve(address.port)
      })
    })
  } catch (err) {
    try {
      server.close()
    } catch {
      // Server may not have opened.
    }
    await cleanupFiles()
    throw err
  }
  server.unref()

  const dispose = (): Promise<void> => {
    if (disposePromise) {
      return disposePromise
    }
    disposed = true
    waits.clear()
    probeHooks = {}
    for (const socket of activeSockets) {
      socket.destroy()
    }
    activeSockets.clear()
    try {
      server.close()
    } catch {
      // Server may already be closed.
    }
    disposePromise = cleanupFiles()
    return disposePromise
  }

  // OpenSSH 8.4+ (FIDO2 -sk support) honours SSH_ASKPASS_REQUIRE=force without needing a fake DISPLAY.
  const env: NodeJS.ProcessEnv = {
    SSH_ASKPASS: wrapperPath,
    SSH_ASKPASS_REQUIRE: 'force',
    ORCA_SSH_ASKPASS_PORT: String(port),
    ORCA_SSH_ASKPASS_TOKEN: token,
    ORCA_SSH_ASKPASS_EXEC: execPath,
    ORCA_SSH_ASKPASS_SCRIPT: clientScriptPath
  }

  return {
    env,
    createCredentialWait: () => createCredentialWait(env, waits),
    sessionKnownHostsFile: join(tempDir, 'known_hosts'),
    approvedFingerprintForHost: (name) => approvals.get(name),
    beginProbe: (hooks = {}) => {
      inProbe = true
      probePromptCount = 0
      cancelled = false
      probeHooks = hooks
    },
    markConnected: () => {
      inProbe = false
      cancelled = false
      probeHooks = {}
      recentPromptTimestamps = []
    },
    wasCancelled: () => cancelled,
    dispose
  }
}
