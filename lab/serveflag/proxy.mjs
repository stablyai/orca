// LAB ONLY. node proxy.mjs <target port>: a link with a rate, a delay and a small queue. Its own process, so a busy client can't slow it.
// stdin takes JSON lines {rate: bytes per second or 0 for no limit, rtt: ms, hold: true to stop reading}; stdout prints the port, then one line per change.
import { createConnection, createServer } from 'node:net'
import { performance } from 'node:perf_hooks'
import { createInterface } from 'node:readline'

const target = +process.argv[2]
const QUEUE = 256 * 1024
const link = { rate: 0, rtt: 0, hold: false }
const pipes = new Set()

/** One direction. The bytes leave the queue at the link's rate, then travel half the round trip. */
function pipe(from, to) {
  const p = { queue: [], bytes: 0, flying: [], free: 0, ended: false }
  const read = () => {
    if (link.hold || p.bytes >= QUEUE) {
      from.pause()
    } else {
      from.resume()
    }
  }
  p.tick = () => {
    const now = performance.now()
    while (p.queue.length > 0 && !link.hold) {
      const part = p.queue[0]
      // Never earlier than now less one timer step, so an idle link saves up no rate.
      const start = Math.max(p.free, now - 16)
      const end = link.rate ? start + (1000 * part.length) / link.rate : now
      if (end > now) {
        break
      }
      p.free = end
      p.queue.shift()
      p.bytes -= part.length
      p.flying.push([now + link.rtt / 2, part])
    }
    while (p.flying.length > 0 && p.flying[0][0] <= now) {
      to.write(p.flying.shift()[1])
    }
    if (p.ended && p.queue.length === 0 && p.flying.length === 0) {
      to.end()
      pipes.delete(p)
    }
    read()
  }
  from.on('data', (d) => {
    // Small parts, so a large read isn't one long block on a slow link.
    for (let i = 0; i < d.length; i += 8192) {
      p.queue.push(d.subarray(i, i + 8192))
    }
    p.bytes += d.length
    p.tick()
  })
  from.on('end', () => (p.ended = true))
  pipes.add(p)
}
setInterval(() => pipes.forEach((p) => p.tick()), 1)
const server = createServer((a) => {
  const b = createConnection({ port: target, host: '127.0.0.1' })
  a.setNoDelay(true)
  b.setNoDelay(true)
  const end = () => (a.destroy(), b.destroy())
  a.on('error', end)
  b.on('error', end)
  pipe(a, b)
  pipe(b, a)
})
server.listen(0, '127.0.0.1', () => console.log(server.address().port))
createInterface({ input: process.stdin }).on('line', (l) => {
  Object.assign(link, JSON.parse(l))
  console.log(l)
})
process.stdin.on('end', () => process.exit(0))
