import { spawnProcess } from '@orca/process-host'
import { once } from 'node:events'
import type { Socket } from 'node:net'
import { Duplex } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import {
  resolveCodexCommand,
  withCliRuntimeOnPath
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { getSpawnArgsForWindows } from '../../shared/shell/launch/windows-batch-spawn'

export type NativeRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>

class NativeCodexConnectionError extends Error {}

export async function withNativeCodexRecoveryServer<T>(
  run: (request: NativeRequest) => Promise<T>
): Promise<T> {
  try {
    return await withNativeCodex(run)
  } catch (error) {
    if (!(error instanceof NativeCodexConnectionError)) {
      throw error
    }
  }

  const command = resolveCodexCommand()
  const { spawnCmd, spawnArgs } = getSpawnArgsForWindows(command, [
    'app-server',
    '--listen',
    'unix://',
    '--enable',
    'goals'
  ])
  // Codex owns the socket and thread writer locks. Keep its server alive after the CLI exits.
  const server = spawnProcess({
    program: spawnCmd,
    args: spawnArgs,
    env: withCliRuntimeOnPath(command, process.env),
    detached: true,
    stdio: 'ignore'
  })
  let launchError: Error | undefined
  server.on('error', (error) => {
    launchError = error
  })
  server.unref()
  const deadline = Date.now() + 10000
  for (;;) {
    await delay(300)
    try {
      return await withNativeCodex(run)
    } catch (error) {
      if (!(error instanceof NativeCodexConnectionError)) {
        throw error
      }
      if (launchError || Date.now() >= deadline) {
        throw new Error('Could not start a native Codex App Server in the current CODEX_HOME.', {
          cause: launchError ?? error
        })
      }
    }
  }
}

export async function withNativeCodex<T>(run: (request: NativeRequest) => Promise<T>): Promise<T> {
  const command = resolveCodexCommand()
  const { spawnCmd, spawnArgs } = getSpawnArgsForWindows(command, ['app-server', 'proxy'])
  const proxy = spawnProcess({
    program: spawnCmd,
    args: spawnArgs,
    env: withCliRuntimeOnPath(command, process.env)
  })
  // The Codex control socket speaks WebSocket over the proxy's stdio, including on Windows.
  const pipe = Duplex.from({ readable: proxy.stdout, writable: proxy.stdin })
  proxy.on('error', (error) => pipe.destroy(error))
  const ws = new WebSocket('ws://localhost/', {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ws types require Socket, but its HTTP upgrade accepts Duplex and guards optional TCP methods.
    createConnection: () => pipe as Socket,
    handshakeTimeout: 5000,
    perMessageDeflate: false
  })
  let id = 0
  let failure: Error | undefined
  let rejectPending: ((error: Error) => void) | undefined
  function fail(error: Error): void {
    failure = error
    rejectPending?.(error)
  }
  proxy.stderr.on('error', fail)
  proxy.stderr.resume()
  ws.on('error', fail)
  ws.on('close', () => fail(new Error('Codex daemon disconnected')))
  const request: NativeRequest = async (method, params) => {
    if (failure) {
      throw failure
    }
    const current = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(`Codex timed out on ${method}`)), 15000)
      function finish(error?: Error, result?: unknown): void {
        clearTimeout(timer)
        ws.off('message', receive)
        rejectPending = undefined
        if (error) {
          reject(error)
        } else {
          resolve(result)
        }
      }
      function receive(data: WebSocket.RawData): void {
        try {
          const frame = JSON.parse(data.toString())
          if (frame.id !== current || frame.method) {
            return
          }
          if (frame.error) {
            finish(new Error(`${method}: ${frame.error.message}`))
          } else {
            finish(undefined, frame.result)
          }
        } catch {
          finish(new Error('Invalid response from Codex'))
        }
      }
      rejectPending = finish
      ws.on('message', receive)
      ws.send(JSON.stringify({ id: current, method, params }))
    })
  }
  try {
    await once(ws, 'open').catch((error: Error) => {
      throw new NativeCodexConnectionError(
        `Cannot connect to the native Codex daemon. Check codex and CODEX_HOME. ${error.message}`
      )
    })
    await request('initialize', {
      clientInfo: { name: 'orca_cli', version: '1.0.0' },
      capabilities: { experimentalApi: true }
    })
    ws.send(JSON.stringify({ method: 'initialized' }))
    return await run(request)
  } finally {
    ws.terminate()
    pipe.destroy()
    proxy.kill()
  }
}
