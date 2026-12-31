import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type net from 'node:net'
import { release } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import { connectMacOSProviderSocket } from './macos-native-provider-socket'
import {
  reapMacOSProviderProcess,
  type MacOSProviderProcessOwner
} from './macos-native-provider-process-reaping'
import { RuntimeClientError } from '../runtime-client-error'
import { COMPUTER_SIDECAR_DEV_BUILD_ENV } from '../sidecar-transport/computer-sidecar-dev-build-env'

const HELPER_CONNECT_TIMEOUT_MS = 10_000

export type StartedMacOSProviderSocket = {
  socket: net.Socket
  socketDirectory: string
  socketPath: string
  socketToken: string
}

// Darwin 22 is macOS 13; Orca.app's own 13.4 minimum already rules out 13.0-13.3.
export function isMacOS13OrNewer(): boolean {
  const darwinMajor = Number.parseInt(release().split('.')[0] ?? '', 10)
  return Number.isFinite(darwinMajor) && darwinMajor >= 22
}

// Suppress stale socket errors without retaining the client or crashing the process.
export function ignoreStaleSocketError(): void {}

export function attachMacOSNativeProviderSocketListeners(
  socket: net.Socket,
  listeners: {
    data: (chunk: string) => void
    close: () => void
    error: (error: Error) => void
  }
): () => void {
  socket.on('data', listeners.data)
  socket.on('close', listeners.close)
  socket.on('error', listeners.error)
  return () => {
    socket.off('data', listeners.data)
    socket.off('close', listeners.close)
    socket.off('error', listeners.error)
    socket.off('error', ignoreStaleSocketError)
    socket.on('error', ignoreStaleSocketError)
  }
}

export class NativeProviderLineBuffer {
  private pending = ''
  private hasCompleteLine = false

  push(chunk: string, handleLine: (line: string) => void): void {
    this.pending += chunk
    this.hasCompleteLine ||= chunk.endsWith('\n') || chunk.includes('\n')
    if (!this.hasCompleteLine) {
      return
    }
    // Keep complete lines retryable if a callback throws.
    this.pending = consumeNativeProviderLines(this.pending, handleLine)
    this.hasCompleteLine = false
  }

  clear(): void {
    this.pending = ''
    this.hasCompleteLine = false
  }
}

export function consumeNativeProviderLines(
  buffer: string,
  handleLine: (line: string) => void
): string {
  let remaining = buffer
  while (true) {
    const newline = remaining.indexOf('\n')
    if (newline === -1) {
      return remaining
    }
    const line = remaining.slice(0, newline)
    remaining = remaining.slice(newline + 1)
    if (line.trim()) {
      handleLine(line)
    }
  }
}

export async function startMacOSNativeProviderSocket({
  helperExecutablePath,
  isCurrent,
  providerProcess
}: {
  helperExecutablePath: string
  isCurrent: (socketPath: string) => boolean
  providerProcess: MacOSProviderProcessOwner
}): Promise<StartedMacOSProviderSocket> {
  // Why: macOS caps socket paths at 104 bytes and TMPDIR can already exceed it (#63955).
  const socketDirectory = mkdtempSync(join('/tmp', 'orca-computer-use-'))
  chmodSync(socketDirectory, 0o700)
  const socketPath = join(socketDirectory, 'provider.sock')
  const socketToken = randomUUID()
  const socketTokenPath = join(socketDirectory, 'provider.token')
  writeFileSync(socketTokenPath, socketToken, { encoding: 'utf8', mode: 0o600 })
  // Spawn the signed helper directly so TCC does not charge LaunchServices activity to Orca.app.
  const provider = spawnProvider(helperExecutablePath, socketPath, socketTokenPath)
  // Own the helper before connecting so shutdown during startup cannot strand it.
  providerProcess.adopt(provider)
  const providerFailure = waitForProviderLaunchFailure(provider)
  const connectAbort = new AbortController()
  try {
    const socket = await Promise.race([
      connectMacOSProviderSocket(socketPath, HELPER_CONNECT_TIMEOUT_MS, connectAbort.signal),
      providerFailure.promise
    ])
    providerFailure.cleanup()
    rmSync(socketTokenPath, { force: true })
    if (!isCurrent(socketPath)) {
      socket.destroy()
      throw new RuntimeClientError(
        'accessibility_error',
        'native macOS provider startup was superseded'
      )
    }
    return { socket, socketDirectory, socketPath, socketToken }
  } catch (error) {
    connectAbort.abort()
    providerFailure.cleanup()
    // Escalate cleanup after failed or superseded startup, even if the helper ignores SIGTERM.
    reapMacOSProviderProcess(provider)
    cleanupSocketDirectory(socketDirectory)
    throw error
  }
}

function cleanupSocketDirectory(socketDirectory: string): void {
  rmSync(socketDirectory, { recursive: true, force: true })
}

function spawnProvider(
  helperExecutablePath: string,
  socketPath: string,
  socketTokenPath: string
): ChildProcess {
  const args = ['--agent', socketPath, '--token-file', socketTokenPath]
  // Why: a dev helper is not nested in Orca.app, so TCC must judge the helper, not the dev spawner.
  if (process.env[COMPUTER_SIDECAR_DEV_BUILD_ENV] === '1') {
    args.push('--self-responsible')
  }
  // Sidecar runtime flags can make an Electron app launched by the helper start as plain Node.
  const env = { ...process.env }
  deleteEnvKeys(env, ['ELECTRON_RUN_AS_NODE', 'BUN_BE_BUN', 'BUN_OPTIONS'])
  const provider = spawn(helperExecutablePath, args, { detached: true, stdio: 'ignore', env })
  provider.unref()
  return provider
}

function waitForProviderLaunchFailure(provider: ChildProcess): {
  promise: Promise<never>
  cleanup: () => void
} {
  let cleanup = (): void => {}
  const promise = new Promise<never>((_resolve, reject) => {
    const fail = (error: Error) => {
      reject(
        new RuntimeClientError(
          'accessibility_error',
          `native macOS helper app failed to start: ${error.message}`
        )
      )
    }
    const exit = (code: number | null, signal: NodeJS.Signals | null) => {
      reject(
        new RuntimeClientError(
          'accessibility_error',
          `native macOS helper app exited before connecting: ${
            typeof code === 'number' ? `code ${code}` : `signal ${signal ?? 'unknown'}`
          }`
        )
      )
    }
    provider.once('error', fail)
    provider.once('exit', exit)
    cleanup = () => {
      provider.off('error', fail)
      provider.off('exit', exit)
    }
  })
  return { promise, cleanup }
}
