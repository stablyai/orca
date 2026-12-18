import { WebSocketServer, type WebSocket } from 'ws'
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
  const touch = z.object({ type: z.enum(['begin', 'move', 'end']), x: coordinate, y: coordinate })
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
  relayInput?: (input: string) => void
) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024,
    perMessageDeflate: false
  })
  const awaitingPong = new WeakSet<WebSocket>()
  const timer = setInterval(() => {
    for (const ws of sockets.clients) {
      if (awaitingPong.has(ws)) {
        ws.terminate()
      } else {
        awaitingPong.add(ws)
        ws.ping()
      }
    }
  }, 20_000).unref()
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== path || req.headers.origin || sockets.clients.size >= 8) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      let held: Extract<z.infer<typeof input>, { type: string }> | undefined
      ws.on('pong', () => awaitingPong.delete(ws))
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        const point = held
        if (point && relayInput) {
          relayInput(JSON.stringify({ ...point, type: 'end' }))
        } else if (point && control) {
          void sendScrcpyInOrder(control, () => sendScrcpyTouch(control, 'end', point.x, point.y))
        }
      })
      ws.on('message', (data, binary) => {
        try {
          if (binary) {
            ws.close(1003)
            return
          }
          const message = input.parse(JSON.parse(data.toString()))
          if (relayInput) {
            if ('type' in message) {
              held = message.type === 'end' ? undefined : message
            }
            relayInput(JSON.stringify(message))
            return
          }
          if (!control) {
            return
          }
          if ('type' in message) {
            held = message.type === 'end' ? undefined : message
            void sendScrcpyInOrder(control, () =>
              sendScrcpyTouch(control, message.type, message.x, message.y)
            )
          } else {
            const send = () =>
              'text' in message
                ? sendScrcpyText(control, message.text, { paste: message.paste === true })
                : sendScrcpyKey(control, message.key, { shift: message.shift })
            void (message.hid ? sendScrcpyHidKey(control, message.hid, send) : send()).catch(() =>
              ws.terminate()
            )
          }
        } catch {
          ws.close(1007)
        }
      })
    })
  })
  return () => {
    clearInterval(timer)
    for (const ws of sockets.clients) {
      ws.terminate()
    }
    sockets.close()
  }
}
