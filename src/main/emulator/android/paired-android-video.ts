import type { AndroidViewerGrants } from './android-viewer-grants'
import { servePairedAndroidControl } from './paired-android-control'
import { randomUUID } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import type { ScrcpyVideoRegistry } from '../scrcpy-video-registry'

/** An attach-scoped URL for an owner's existing scrcpy stream. ADB stays on the device host. */
export async function listenForPairedAndroidVideo(
  registry: ScrcpyVideoRegistry,
  device: string,
  relayInput?: (input: string) => void,
  sharedScreenOn?: () => boolean | null,
  backend: 'android' | 'ios' = 'android',
  grants?: AndroidViewerGrants
) {
  const path = `/${randomUUID()}/${backend === 'ios' ? 'stream.avcc' : 'stream.scrcpy'}`
  const viewers = new Set<ServerResponse>()
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || !req.url || req.headers.origin) {
      res.writeHead(404).end()
      return
    }
    if (viewers.size >= 8) {
      res.writeHead(503).end('This Android device already has eight viewers.')
      return
    }
    if (req.url !== path) {
      const release =
        req.url.endsWith('/stream.scrcpy') &&
        grants?.watch(req.url.slice(0, -'/stream.scrcpy'.length), true, () => res.destroy())
      if (!release) {
        res.writeHead(404).end()
        return
      }
      res.once('close', release)
    }
    req.socket.setKeepAlive(true, 15_000)
    // Send an ignored preview packet only when this viewer's socket has been idle.
    res.setTimeout(15_000, () => {
      if (res.writableNeedDrain) {
        res.destroy()
      } else {
        res.write(Buffer.from([0, 0, 0, 2, 4, 0]))
      }
    })
    viewers.add(res)
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Orca-Heartbeat': '1'
    })
    res.flushHeaders()
    // Initial replay is bounded by the registry. Allow its bytes in addition to live backpressure.
    let replaying = true
    let replayBytes = 0
    const unsubscribe = registry.subscribe(device, (event) => {
      if (
        event.type === 'end' ||
        (!replaying && res.writableLength > replayBytes + 4 * 1024 * 1024)
      ) {
        res.destroy()
      } else if (event.type === 'frame' && !res.destroyed) {
        const { bytes, config, keyFrame } = event.frame
        const header = Buffer.allocUnsafe(5)
        header.writeUInt32BE(bytes.byteLength + 1)
        header[4] = config ? 1 : keyFrame ? 2 : 3
        res.cork()
        res.write(header)
        res.write(Buffer.from(bytes))
        res.uncork()
      }
    })
    replaying = false
    replayBytes = res.writableLength
    res.once('drain', () => {
      replayBytes = 0
    })
    res.once('close', () => {
      viewers.delete(res)
      unsubscribe()
    })
  })
  const control = registry.control(device)
  if (!control && !relayInput) {
    throw new Error('The Android control stream ended.')
  }
  const closeControl = servePairedAndroidControl(
    server,
    path.replace('/stream.scrcpy', '/control.scrcpy').replace('/stream.avcc', '/control.simulator'),
    control,
    relayInput,
    sharedScreenOn ?? control?.readScreenOn?.bind(control),
    grants
  )
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error) => {
      closeControl()
      reject(error)
    })
    server.listen(0, '127.0.0.1', resolve)
  })
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string') {
    closeControl()
    server.close()
    throw new Error('The Android video listener has no TCP address.')
  }
  const { port } = address
  return {
    port,
    url: `http://127.0.0.1:${port}${path}`,
    close() {
      closeControl()
      server.close()
      server.closeAllConnections()
    }
  }
}
