import type { AndroidViewerGrants } from './android-viewer-grants'
import {
  pairedSimulatorInput,
  pairedSimulatorText
} from '../../../shared/emulator/paired-simulator-input'
import { startRemoteRuntimeSocketLiveness } from '../../../shared/remote-runtime/remote-runtime-socket-liveness'
import { WebSocketServer } from 'ws'
import type { Server } from 'node:http'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { sendScrcpyTouch } from './scrcpy-control-input'
import {
  sendScrcpyHidKey,
  sendScrcpyInOrder,
  sendScrcpyKey,
  sendScrcpyText
} from './scrcpy-input-queue'
import type { ScrcpyControlTarget } from './scrcpy-stream-session'

const input = lazyZodSchema(() => {
  const coordinate = z.number().min(0).max(1)
  const touch = z.object({
    type: z.enum(['begin', 'move', 'end']),
    x: coordinate,
    y: coordinate,
    relayPointer: z.number().int().nonnegative().optional()
  })
  const hid = z.object({ usage: z.number().int().min(0).max(255), shift: z.boolean() }).optional()
  return z.union([
    touch,
    z.object({ text: z.string(), paste: z.boolean().optional(), hid }),
    z.object({ key: z.string(), shift: z.boolean(), hid })
  ])
})

export function servePairedAndroidControl(
  server: Server,
  path: string,
  control: ScrcpyControlTarget | null,
  relayInput?: (input: string) => void,
  readScreenOn?: () => boolean | null | Promise<boolean | null>,
  grants?: AndroidViewerGrants
) {
  let nextPointer = 0
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024,
    perMessageDeflate: false
  })
  // Share one serialized display probe across all viewers. Closing the final socket parks it.
  let polling = false
  let closed = false
  let timer: NodeJS.Timeout | undefined
  async function pollScreen() {
    if (polling || !readScreenOn || closed || !sockets.clients.size) {
      return
    }
    polling = true
    let state: boolean | null = null
    try {
      state = await readScreenOn()
    } catch {
      // A disconnected or unsupported handset has unknown display state.
    } finally {
      polling = false
    }
    if (closed || !sockets.clients.size) {
      return
    }
    const message = state === null ? 'screen:unknown' : state ? 'screen:on' : 'screen:off'
    for (const client of sockets.clients) {
      if (client.readyState === client.OPEN) {
        client.send(message)
      }
    }
    timer = setTimeout(() => void pollScreen(), 2000).unref()
  }
  server.on('upgrade', (req, socket, head) => {
    if (closed || !req.url || req.headers.origin || sockets.clients.size >= 8) {
      socket.destroy()
      return
    }
    const lifetime = new AbortController()
    const { signal } = lifetime
    socket.once('close', () => lifetime.abort())
    if (req.url !== path) {
      const release =
        req.url.endsWith('/control.scrcpy') &&
        grants?.watch(req.url.slice(0, -'/control.scrcpy'.length), false, () => {
          lifetime.abort()
          socket.destroy()
        })
      if (!release) {
        socket.destroy()
        return
      }
      socket.once('close', release)
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      clearTimeout(timer)
      void pollScreen()
      const pointer = nextPointer++
      type Touch = Extract<z.infer<typeof input>, { type: string }>
      const held = new Map<number, { point: Touch; id: bigint }>()
      const simulatorReleases = new Map<number, Uint8Array>()
      const forwardSimulator = (bytes: Uint8Array) =>
        relayInput?.(JSON.stringify({ simulatorInput: Buffer.from(bytes).toString('base64') }))
      const monitor = startRemoteRuntimeSocketLiveness({
        ping: () => {
          ws.ping()
          return true
        },
        onDead: () => ws.terminate()
      })
      ws.on('pong', monitor.notePong)
      ws.once('close', monitor.stop)
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        lifetime.abort()
        for (const release of simulatorReleases.values()) {
          forwardSimulator(release)
        }
        for (const { point, id } of held.values()) {
          if (relayInput) {
            relayInput(JSON.stringify({ ...point, type: 'end', relayPointer: pointer }))
          } else if (control) {
            void sendScrcpyInOrder(control, () =>
              sendScrcpyTouch(control, 'end', point.x, point.y, id)
            )
          }
        }
      })
      ws.on('message', (data, binary) => {
        if (closed || socket.destroyed) {
          return
        }
        try {
          if (relayInput && path.endsWith('/control.simulator')) {
            if (!binary) {
              relayInput(JSON.stringify(pairedSimulatorText.parse(JSON.parse(data.toString()))))
              return
            }
            if (!Buffer.isBuffer(data)) {
              ws.close(1003)
              return
            }
            forwardSimulator(pairedSimulatorInput(data, simulatorReleases))
            return
          }
          if (binary || path.endsWith('/control.simulator')) {
            ws.close(1003)
            return
          }
          const message = input.parse(JSON.parse(data.toString()))
          if (relayInput) {
            if ('type' in message) {
              message.relayPointer = pointer
              if (message.type === 'end') {
                held.clear()
              } else {
                held.set(pointer, { point: message, id: BigInt(pointer) })
              }
            }
            relayInput(JSON.stringify(message))
            return
          }
          if (!control) {
            return
          }
          if ('type' in message) {
            void sendScrcpyInOrder(
              control,
              () => {
                // Scope relay IDs to the upstream socket so another viewer can't release them.
                const slot = message.relayPointer ?? -1
                const prior = held.get(slot)
                if (!prior && (held.size >= 8 || message.type !== 'begin')) {
                  return false
                }
                const id = prior?.id ?? BigInt(slot === -1 ? pointer : nextPointer++)
                const sent = sendScrcpyTouch(control, message.type, message.x, message.y, id)
                if (sent) {
                  if (message.type === 'end') {
                    held.delete(slot)
                  } else {
                    held.set(slot, { point: message, id })
                  }
                }
                return sent
              },
              signal
            )
          } else {
            const send = () =>
              'text' in message
                ? sendScrcpyText(control, message.text, { signal, paste: message.paste === true })
                : sendScrcpyKey(control, message.key, { signal, shift: message.shift })
            void (
              message.hid ? sendScrcpyHidKey(control, message.hid, send, signal) : send()
            ).catch(() => ws.terminate())
          }
        } catch {
          ws.close(1007)
        }
      })
    })
  })
  return () => {
    closed = true
    clearTimeout(timer)
    for (const ws of sockets.clients) {
      ws.terminate()
    }
    sockets.close()
  }
}
