import { randomBytes, timingSafeEqual } from 'node:crypto'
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
import { SystemSshAskpassPromptWindow } from './system-ssh-askpass-prompt-window'
import { findForcedUserAskpass, type UserAskpassRequest } from './user-askpass-helper'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export {
  classifySystemSshAskpassPrompt,
  supportsSystemSshAskpass
} from './system-ssh-askpass-prompt'

const MAX_ACTIVE_ASKPASS_SOCKETS = 16
const ASKPASS_PREAUTH_TIMEOUT_MS = 10_000

export type SystemSshAskpassProbeHooks = {
  onInteractionStart?: () => void
  onInteractionComplete?: () => void
}

export type SystemSshAskpassBridge = {
  env: NodeJS.ProcessEnv
  /** Arm per-probe timeout hooks and reset probe cancellation/budget before spawning a probe. */
  beginProbe: (hooks?: SystemSshAskpassProbeHooks) => void
  /** Detach probe hooks once connected so subsequent commands keep askpass without touching settled timers. */
  markConnected: () => void
  wasCancelled: () => boolean
  dispose: () => Promise<void>
}

export type CreateSystemSshAskpassBridgeOptions = {
  fallbackHostDetail: string
  requestCredential: (
    kind: SshCredentialKind,
    detail: string,
    echo: boolean,
    /** Aborts when the ssh that asked has gone, so nothing can use the answer. */
    abandoned: AbortSignal,
    /** Set when the user's own helper must answer instead of Orca's dialog. */
    userAskpass?: UserAskpassRequest
  ) => Promise<string | null | undefined>
  /** The host refused the user's helper after sign-in, so later commands must not run it again. */
  onUserAskpassRefused?: (prompt: string, answer: string) => void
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
  const helperPath = findForcedUserAskpass()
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
  let probeHooks: SystemSshAskpassProbeHooks = {
    onInteractionStart: options.onInteractionStart,
    onInteractionComplete: options.onInteractionComplete
  }
  const promptWindow = new SystemSshAskpassPromptWindow()
  let cancelled = false
  let disposed = false
  let disposePromise: Promise<void> | null = null
  let promptQueue: Promise<void> = Promise.resolve()

  const handleRequest = async (
    socket: Socket,
    rawLine: string,
    abandoned: AbortSignal
  ): Promise<void> => {
    // Its command may have ended while this request waited behind another prompt.
    if (abandoned.aborted) {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawLine)
    } catch {
      socket.destroy()
      return
    }
    if (!isPlainRecord(parsed) || !tokensEqual(expectedToken, parsed.token)) {
      socket.destroy()
      return
    }
    const prompt = typeof parsed.prompt === 'string' ? parsed.prompt : ''
    const promptType = typeof parsed.promptType === 'string' ? parsed.promptType : ''
    // Pid 1 means that ssh died and its askpass was reparented.
    const sshPid = typeof parsed.ssh === 'number' && parsed.ssh > 1 ? parsed.ssh : null
    const classification = classifySystemSshAskpassPrompt(
      prompt,
      promptType,
      options.fallbackHostDetail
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
    const admitted = disposed || cancelled ? null : promptWindow.admit(sshPid, prompt)
    if (!admitted) {
      writeJsonReply(socket, { ok: false })
      return
    }
    probeHooks.onInteractionStart?.()
    const { kind, detail, echo } = classification
    let answer: string | null | undefined
    let helperAnswered = false
    try {
      if (helperPath) {
        const userAskpass = { helperPath, prompt }
        answer = await options.requestCredential(kind, detail, echo, abandoned, userAskpass)
        helperAnswered = typeof answer === 'string'
      }
      if (answer === undefined && !abandoned.aborted) {
        answer = await options.requestCredential(kind, detail, echo, abandoned)
      }
    } catch {
      writeJsonReply(socket, { ok: false })
      return
    }
    if (disposed) {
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
    if (helperAnswered && promptWindow.isRefusedAnswer(admitted, answer)) {
      cancelled = true
      options.onUserAskpassRefused?.(prompt, answer)
      writeJsonReply(socket, { ok: false })
      return
    }
    probeHooks.onInteractionComplete?.()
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
      const line = buffer.slice(0, newlineIndex)
      promptQueue = promptQueue
        .then(() => handleRequest(socket, line, abandonment.signal))
        .catch(() => writeJsonReply(socket, { ok: false }))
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
    beginProbe: (hooks = {}) => {
      promptWindow.beginProbe()
      cancelled = false
      probeHooks = hooks
    },
    markConnected: () => {
      promptWindow.markConnected()
      cancelled = false
      probeHooks = {}
    },
    wasCancelled: () => cancelled,
    dispose
  }
}
