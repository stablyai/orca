import { spawn } from 'node:child_process'
import { sensor } from './host.mjs'
import { Scheduler } from './scheduler.mjs'
import { setTimeout as delay } from 'node:timers/promises'

export function runTool(program, args, { cwd, signal, width }) {
  const env = { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' }
  const argv = [...args]
  if (width) {
    const name = program
      .split(/[\\/]/)
      .pop()
      .replace(/\.exe$/i, '')
    if (
      name === 'make' &&
      !env.MAKEFLAGS &&
      !env.MFLAGS &&
      !env.GNUMAKEFLAGS &&
      !args.some((a) => /^-j|^--jobs/.test(a))
    ) {
      argv.unshift(`-j${width}`)
    }
    if (name === 'cargo') {
      env.CARGO_BUILD_JOBS ??= String(width)
    }
    if (name === 'cmake') {
      env.CMAKE_BUILD_PARALLEL_LEVEL ??= String(width)
    }
    if (name === 'jest' && !args.some((a) => /^(-w|--maxWorkers|--runInBand)/.test(a))) {
      argv.unshift(`--maxWorkers=${width}`)
    }
  }
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(program, argv, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    let stdout = '',
      stderr = '',
      failure
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => {
      stdout = (stdout + d).slice(-8192)
    })
    child.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-8192)
    })
    child.on('error', (e) => {
      failure = e
    })
    // Drain an active tool before returning its lease, including on cancellation.
    child.on('close', (code, sig) => {
      if (signal?.aborted) {
        reject(signal.reason)
      } else if (failure || code !== 0) {
        reject(failure ?? new Error(`${program} ${sig ?? code} ${stderr}`))
      } else {
        resolve(stdout)
      }
    })
  })
}

export async function withHost(mode, work, observe = () => {}, preflight = false) {
  if (!['fifo', 'adaptive', 'off'].includes(mode)) {
    throw new Error('Unknown scheduling mode')
  }
  const scheduler = new Scheduler(mode)
  const controller = new AbortController()
  const { signal } = controller
  const read = sensor()
  let timer,
    stopped = false
  async function sample() {
    const s = await read()
    if (stopped) {
      return
    }
    observe(s)
    scheduler.sample(s)

    timer = setTimeout(() => sample().catch((e) => controller.abort(e)), 2000)
  }
  const active = new Set()
  function submit(job, task, local) {
    const combined = local ? AbortSignal.any([signal, local]) : signal
    const promise = scheduler.submit(
      job,
      async (width, jobSignal) => {
        try {
          return await task(width, jobSignal)
        } catch (error) {
          if (!local?.aborted) {
            controller.abort(error)
          }
          throw error
        }
      },
      combined
    )
    active.add(promise)
    promise.then(
      () => active.delete(promise),
      () => active.delete(promise)
    )
    return promise
  }
  async function warmup() {
    await read()
    await delay(200)
    if (!stopped) {
      await sample()
    }
  }
  try {
    if (mode !== 'off') {
      if (preflight) {
        await warmup()
      } else {
        warmup().catch((e) => controller.abort(e))
      }
    }
    const result = await work(submit, signal)
    signal.throwIfAborted()
    return result
  } finally {
    stopped = true
    clearTimeout(timer)
    controller.abort()
    await Promise.allSettled(active)
    scheduler.queue.close()
  }
}
