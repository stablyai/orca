import { PassThrough, Transform, type Readable, type Writable } from 'node:stream'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  createIncrementalNdjsonFramer,
  encodeNdjson
} from '../../shared/json-stream/main-process-ndjson-framer'
import { AcpJsonRpcPeer } from '../acp/transport/acp-json-rpc-peer'
import { ZcodeChat } from './zcode-chat'

const jsonObject = lazyZodSchema(() => z.record(z.string(), z.unknown()))

// ZCode rejects the JSON-RPC version field, but uses the same request and reply envelopes.
function envelopes(inbound: boolean): Transform {
  const framer = createIncrementalNdjsonFramer(
    (record) => {
      const parsed = jsonObject.safeParse(record)
      if (!parsed.success) {
        if (!inbound) {
          throw new Error('Invalid ZCode protocol frame')
        }
        return
      }
      const frame = { ...parsed.data }
      if (inbound) {
        frame.jsonrpc = '2.0'
      } else {
        delete frame.jsonrpc
      }
      stream.push(encodeNdjson(frame))
    },
    () => {
      // Ignore stray non-JSON stdout lines from ZCode plugins/banners; outbound frames are ours.
      if (!inbound) {
        throw new Error('Invalid ZCode protocol frame')
      }
    }
  )
  const stream = new Transform({
    decodeStrings: false,
    transform(chunk: string, _encoding, done) {
      try {
        framer.feed(chunk)
        done()
      } catch (error) {
        done(error instanceof Error ? error : new Error('Invalid ZCode frame'))
      }
    }
  })
  return stream
}

export function zcodeAcpBridge(
  input: Readable,
  output: Writable
): { input: Readable; output: Writable } {
  const fromHost = new PassThrough()
  const toHost = new PassThrough()
  const fromServer = envelopes(true)
  const toServer = envelopes(false)
  let closed = false
  const shutdown = () => {
    if (closed) {
      return
    }
    closed = true
    chat.close()
    host.close()
    server.close()
    fromHost.destroy()
    toHost.end()
    fromServer.destroy()
    toServer.destroy()
    input.off('error', shutdown)
    output.off('error', shutdown)
    output.off('close', shutdown)
    input.off('close', shutdown)
  }
  const host = new AcpJsonRpcPeer(fromHost, toHost, {
    onRequest: (method, params) => chat.request(method, params),
    onNotification: (method, params) => chat.notify(method, params),
    onClose: shutdown
  })
  const server = new AcpJsonRpcPeer(fromServer, toServer, {
    onRequest: (method, params, context) => chat.serverRequest(method, params, context.signal),
    onNotification: (method, params) => chat.event(method, params),
    onClose: shutdown
  })
  const chat = new ZcodeChat(host, server)
  input.once('error', shutdown)
  input.once('close', shutdown)
  output.once('error', shutdown)
  output.once('close', shutdown)
  toServer.once('error', shutdown)
  input.setEncoding('utf8')
  toServer.pipe(output, { end: false })
  input.pipe(fromServer)
  return { input: toHost, output: fromHost }
}
