import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { vi } from 'vitest'
import { FrameDecoder } from '#shared/remote-runtime/relay/relay-frame-decoder'
import { WSL_HOOK_FS_METHODS } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  MessageType,
  encodeJsonRpcFrame,
  parseJsonRpcMessage
} from '../../ssh/protocol/remote-frame-protocol'
import type { MultiplexerTransport } from '../../ssh/protocol/ssh-multiplexer-transport-writer'

export const createFakeChild = () => {
  const proc = new EventEmitter()
  const kill = vi.fn(() => true)
  Object.assign(proc, { kill })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WslHookRelayManager only listens for 'close' and calls kill().
  return { child: proc as unknown as ChildProcessWithoutNullStreams, kill }
}

export const createFakeGuestTransport = (agents = ['claude']) => {
  let onData: ((data: Buffer) => void) | undefined
  let onClose: (() => void) | undefined
  let guestSeq = 0
  let closed = false
  const decoder = new FrameDecoder(
    (frame) => {
      if (frame.type !== MessageType.Regular || closed) {
        return
      }
      const msg = parseJsonRpcMessage(frame.payload)
      if (!('id' in msg) || !('method' in msg)) {
        return
      }
      const result =
        msg.method === WSL_HOOK_FS_METHODS.home
          ? { ok: true, home: '/home/u' }
          : msg.method === 'preflight.detectAgents'
            ? { agents, versions: { claude: 'claude 1.0.0' } }
            : {}
      const reply = encodeJsonRpcFrame({ jsonrpc: '2.0', id: msg.id, result }, ++guestSeq, frame.id)
      queueMicrotask(() => {
        if (!closed) {
          onData?.(reply)
        }
      })
    },
    () => {}
  )
  const transport: MultiplexerTransport = {
    write: (data) => {
      decoder.feed(data)
      return true
    },
    onData: (cb) => {
      onData = cb
    },
    onClose: (cb) => {
      onClose = cb
    },
    close: () => {
      if (closed) {
        return
      }
      closed = true
      onClose?.()
    }
  }
  return { transport, isClosed: () => closed }
}
