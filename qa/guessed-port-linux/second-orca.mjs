// The second Orca (user "other", spare port) and the gate on 6768. Shared by dry-run.mjs and probe.mjs.
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export const GUESSED_PORT = 6768
export const SPARE_PORT = 7300
const HOME = '/home/other'

const started = Date.now()
export const say = (...parts) =>
  console.log(((Date.now() - started) / 1000).toFixed(1).padStart(6), new Date().toISOString().slice(11, 23), ...parts)

/** Never blocks the event loop: the gate must keep passing bytes. */
export const run = (file, args, timeout = 30_000) =>
  new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout }, (error, stdout, stderr) =>
      resolve(error ? `FAILED ${String(stderr || error.message).slice(0, 300)}` : stdout.trim())
    )
  })
export const asRoot = (script, timeout) => run('sudo', ['bash', '-c', script], timeout)
export const asUser = (user, script) => run('sudo', ['-u', user, '-H', 'bash', '-c', script])

export async function until(what, ms, check, pause = 500) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await check()
    if (value) {
      return value
    }
    await sleep(pause)
  }
  throw new Error(`timed out: ${what}`)
}

/** Same layout as a managed install: <base>/slot beside <base>/runtimes/node-<sha>/bin/node. */
export async function layOutSecondOrca(template, node) {
  const target = join(template, 'targets/linux-x64-glibc')
  const marker = readFileSync(join(target, '.runtime-node'), 'utf8').trim()
  const actual = createHash('sha256').update(readFileSync(node)).digest('hex')
  if (actual !== marker) {
    throw new Error(`the Node at ${node} is ${actual}, the server files want ${marker}`)
  }
  const base = `${HOME}/o`
  const runtime = `${base}/runtimes/node-${marker}/bin`
  const done = await asRoot(
    `set -e; mkdir -p ${base}/slot ${runtime}; cp -r '${template}'/. ${base}/slot/; rm -rf ${base}/slot/targets ${base}/slot/orcad-template.json; ` +
      `cp -r '${target}'/. ${base}/slot/; cp '${node}' ${runtime}/node; echo '0.1.0+000000000000' > ${base}/slot/.version; ` +
      `chmod 755 ${runtime}/node ${base}/slot/bin/* ${base}/slot/ripgrep/linux-x64/rg; ` +
      `find ${base}/slot/node_modules/node-pty/build -type f -exec chmod 755 {} +; chown -R other ${HOME}; echo laid-out`,
    120_000
  )
  if (done !== 'laid-out') {
    throw new Error(`layout: ${done}`)
  }
  return { slot: `${base}/slot`, node: `${runtime}/node` }
}

export async function startSecondOrca({ slot, node }) {
  await asRoot(
    `cd ${slot} && sudo -u other env -i HOME=${HOME} PATH=/usr/bin:/bin setsid nohup ${node} --disable-wasm-trap-handler ` +
      `--wasm-max-mem-pages=1024 --max-semi-space-size=8 ${slot}/orcad.js --json --bind 127.0.0.1 --port ${SPARE_PORT} ` +
      `> /tmp/second.log 2>&1 < /dev/null & sleep 1`
  )
  try {
    return await until('the second Orca answers a handshake', 90_000, () => serverKeyAt(SPARE_PORT))
  } catch (error) {
    say('second Orca log', await asRoot('head -c 1500 /tmp/second.log'))
    throw error
  }
}

export const stopSecondOrca = () => asRoot('pkill -u other || true')

/** Real handshake opening: the server answers in clear text with its own key. Null when it does not answer. */
export function serverKeyAt(port, ms = 5000) {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`)
    const finish = (key) => {
      clearTimeout(timer)
      resolve(key)
      socket.close()
    }
    const timer = setTimeout(() => finish(null), ms)
    socket.addEventListener('error', () => finish(null))
    socket.addEventListener('close', () => finish(null))
    socket.addEventListener('open', () =>
      socket.send(
        JSON.stringify({
          type: 'e2ee_hello',
          v: 2,
          clientPublicKeyB64: randomBytes(32).toString('base64'),
          clientNonceB64: randomBytes(32).toString('base64'),
          capabilities: { framing: [2], payloadKinds: ['text', 'binary'] },
          context: { protocol: 'orca-mobile-e2ee', initiator: 'mobile', responder: 'desktop', transport: 'direct' }
        })
      )
    )
    socket.addEventListener('message', (event) => {
      try {
        const reply = JSON.parse(String(event.data))
        finish(reply.type === 'e2ee_ready' ? (reply.desktopPublicKeyB64 ?? null) : null)
      } catch {
        finish(null)
      }
    })
  })
}

export const short = (key) => createHash('sha256').update(String(key)).digest('hex').slice(0, 10)

/**
 * 6768 accepts and stays silent. Once armed, the first connection `isTunnel` accepts is held silent
 * and every later one is passed to the second Orca.
 */
export async function openGate(ownerOf, isTunnel, port = GUESSED_PORT) {
  const gate = { armed: false, arrived: false, held: new Set(), passed: 0, answered: 0 }
  let count = 0
  const server = createServer((socket) => {
    const id = ++count
    const hold = () => {
      gate.held.add(socket)
      socket.on('close', () => {
        gate.held.delete(socket)
        say(`6768 #${id} (held) closed by the other side`)
      })
    }
    socket.on('error', () => {})
    socket.pause()
    void ownerOf(socket.remotePort).then((owner) => {
      if (!gate.armed || !isTunnel(owner)) {
        say(`6768 #${id} from ${owner}: HELD SILENT (not the guessed tunnel)`)
        hold()
        socket.resume()
        return
      }
      if (!gate.arrived) {
        gate.arrived = true
        say(`6768 #${id} from ${owner}: GUESSED TUNNEL ARRIVED, held silent; later ones are passed on from now`)
        hold()
        socket.resume()
        return
      }
      gate.passed++
      say(`6768 #${id} from ${owner}: PASSED to the second Orca`)
      const onward = connect(SPARE_PORT, '127.0.0.1')
      let answered = false
      onward.on('error', () => socket.destroy())
      onward.on('data', (chunk) => {
        if (!answered && chunk.includes('e2ee_ready')) {
          answered = true
          gate.answered++
          say(`6768 #${id}: the second Orca sent its key through this connection`)
        }
      })
      onward.pipe(socket)
      socket.pipe(onward)
      socket.on('close', () => {
        onward.destroy()
        say(`6768 #${id} closed`)
      })
      onward.on('close', () => socket.destroy())
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  gate.close = () => {
    for (const socket of gate.held) {
      socket.destroy()
    }
    return new Promise((resolve) => server.close(resolve))
  }
  return gate
}

/** "sshd/remote" for the process that opened a loopback connection from this local port. */
export async function ownerByPort(port) {
  const line = await asRoot(`ss -Htnp state established 'sport = :${port}' | head -1`)
  const [, name, pid] = /"([^"]+)",pid=(\d+)/.exec(line) ?? []
  return name ? `${name}/${await asRoot(`stat -c %U /proc/${pid}`)}` : 'unknown'
}
