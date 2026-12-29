import { spawnProcess } from '@orca/process-host'
import type net from 'node:net'
import type { Readable, Writable } from 'node:stream'
import type { RustPtyHostEndpoint } from './rust-pty-host-endpoint'
import type { BufferedPtyEvent, DecodedHostFrame, RustPtyFrameDecoder } from './rust-pty-wire'

const FORCE_KILL_GRACE_MS = 1_500

export function attachRustPtyStreamDecoder(params: {
  readable: Readable
  decoder: RustPtyFrameDecoder
  onDataFrame: (ptyId: number, event: BufferedPtyEvent) => void
  onJsonFrame: (value: unknown) => void
  onError: (error: unknown) => void
}): void {
  params.readable.on('data', (chunk: Buffer) => {
    let frames: DecodedHostFrame[]
    try {
      frames = params.decoder.push(chunk)
    } catch (error) {
      params.onError(error)
      return
    }
    for (const frame of frames) {
      try {
        if (frame.kind === 'data') {
          params.onDataFrame(frame.ptyId, {
            type: 'data',
            fgPgid: frame.fgPgid,
            data: frame.data
          })
        } else {
          params.onJsonFrame(frame.value)
        }
      } catch (error) {
        console.error('[rust-pty-host] frame delivery failed:', error)
      }
    }
  })
}

export type RustPtyClientStreamInit =
  | { kind: 'stdio'; binaryPath: string }
  | { kind: 'detached'; socket: net.Socket; endpoint: RustPtyHostEndpoint; binaryPath?: string }

export type OpenedRustPtyStream = {
  readable: Readable
  writable: Writable
  closeTransport: () => void
}

export function openRustPtyClientStream(
  init: RustPtyClientStreamInit,
  onFatal: (error: Error) => void
): OpenedRustPtyStream {
  if (init.kind === 'detached') {
    return {
      readable: init.socket,
      writable: init.socket,
      closeTransport: () => {
        try {
          init.socket.destroy()
        } catch {}
      }
    }
  }
  const child = spawnProcess({
    program: init.binaryPath,
    args: ['--pty-bridge'],
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const { stdin, stdout, stderr } = child
  if (!stdin || !stdout || !stderr) {
    throw new Error('orca-terminal-host spawned without stdio pipes')
  }
  let childExited = false
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null
  stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim()
    if (text) {
      console.warn(`[rust-pty-host] ${text}`)
    }
  })
  child.once('error', (error) => onFatal(error))
  child.once('close', (code, signal) => {
    childExited = true
    if (forceKillTimer) {
      clearTimeout(forceKillTimer)
      forceKillTimer = null
    }
    onFatal(new Error(`orca-terminal-host exited (code=${String(code)}, signal=${String(signal)})`))
  })
  return {
    readable: stdout,
    writable: stdin,
    closeTransport: () => {
      try {
        stdin.destroy()
      } catch {}
      if (!childExited && !forceKillTimer) {
        forceKillTimer = setTimeout(() => {
          forceKillTimer = null
          if (!childExited) {
            try {
              child.kill()
            } catch {}
          }
        }, FORCE_KILL_GRACE_MS)
        forceKillTimer.unref?.()
      }
    }
  }
}
