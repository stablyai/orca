// Child processes the supervisor owns (orca serve, litestream) and the small files it shares with orca.
import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { rename, writeFile, readFile } from 'node:fs/promises'

export function startChild(name, command, args, env, onExit) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'inherit', 'inherit'] })
  child.once('exit', (code, signal) => onExit({ name, code, signal }))
  child.once('error', (error) => {
    console.error(`[ha] ${name} failed to start: ${error.message}`)
  })
  return child
}

/** SIGTERM, then SIGKILL after graceMs; resolves when the child is gone. */
export function stopChild(child, graceMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), graceMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

export function killNow(child) {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
  }
}

let tmpCounter = 0

/** Unique temp name per write: concurrent writers of one file (heartbeat and renew) must not share it. */
export async function writeFileAtomic(path, text, mode = 0o600) {
  tmpCounter += 1
  const tmp = `${path}.${process.pid}.${tmpCounter}.tmp`
  await writeFile(tmp, text, { mode })
  await rename(tmp, path)
}

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

export function tcpAnswers(port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    const done = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}
