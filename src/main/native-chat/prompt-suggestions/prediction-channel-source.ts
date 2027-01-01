export const predictionChannelSource = String.raw`
import * as predictionFs from 'node:fs'
import { join as predictionPath, win32 as predictionWindowsPath } from 'node:path'
import { randomUUID as predictionId } from 'node:crypto'
function predictionChannel(dir, onClear) {
  if (!dir) return
  const fs = predictionFs
  const path = (name) => predictionPath(dir, name)
  const instruction =
    'Predict the most likely next message from the user in their language. One short line only. If unclear or done, return NO_PREDICTION. Never use tools.'
  let watcher, active, ready, run, expiry
  const remove = (name) => {
    try {
      fs.unlinkSync(path(name))
    } catch {}
  }
  function clear() {
    clearTimeout(expiry)
    active?.abort.abort()
    active = ready = run = undefined
    onClear()
    remove('prediction.ready')
  }
  function shutdown() {
    watcher?.close()
    watcher = undefined
    clear()
  }
  function write(name, value) {
    const data = JSON.stringify(value)
    if (Buffer.byteLength(data) > 8192) throw new Error('Prediction exceeds packet limit')
    const staged = name + '.tmp'
    fs.writeFileSync(path(staged), data, { mode: 0o600, flag: 'wx' })
    try {
      fs.renameSync(path(staged), path(name))
    } finally {
      remove(staged)
    }
  }
  async function receive(name) {
    if (
      !name ||
      !/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.(predict|cancel)$/.test(
        name
      )
    )
      return
    const id = name.slice(0, 36)
    if (name.endsWith('.cancel')) {
      if (active?.id === id) active.abort.abort()
      if (!fs.existsSync(path(id + '.predict'))) remove(name)
      return
    }
    if (!ready || active) return
    const info = fs.lstatSync(path(name))
    if (!info.isFile() || info.size > 1024) return
    const req = JSON.parse(fs.readFileSync(path(name), 'utf8'))
    const left = req.expires - Date.now()
    if (
      req.version !== 1 ||
      req.id !== id ||
      req.nonce !== ready.nonce ||
      !Number.isSafeInteger(left) ||
      left <= 0 ||
      left > 15000
    )
      return
    clearTimeout(expiry)
    const source = ready
    ready = undefined
    remove(name)
    remove('prediction.ready')
    const abort = new AbortController()
    active = { id, abort }
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(left)])
    const output = { id, nonce: source.nonce, version: 1 }
    try {
      if (!fs.existsSync(path(id + '.cancel'))) await run(source, instruction, signal, output)
    } catch {
    } finally {
      if (active?.id === id) {
        active = undefined
        run = undefined
        onClear()
        remove(id + '.cancel')
        if (!signal.aborted) write(id + '.result', output)
      }
    }
  }
  function start() {
    shutdown()
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const deletedDir = process.platform === 'win32' ? predictionWindowsPath.toNamespacedPath(dir) : null
      watcher = fs.watch(dir, (event, name) => {
        if (deletedDir && event === 'rename' && name === deletedDir) return shutdown()
        if (name) void receive(name).catch(() => {})
      })
      watcher.on('error', shutdown)
    } catch {}
  }
  function offer(data, sample) {
    if (!watcher || active) return
    clearTimeout(expiry)
    expiry = setTimeout(clear, 60000)
    expiry.unref?.()
    ready = { ...data, completedAt: Date.now(), version: 1, nonce: predictionId() }
    run = sample
    try {
      write('prediction.ready', ready)
    } catch {
      clear()
    }
  }
  return { start, clear, shutdown, offer }
}
`
