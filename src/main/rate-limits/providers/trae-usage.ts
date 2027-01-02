import { homedir } from 'node:os'
import { spawnProcess } from '@orca/process-host'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TraeUsage } from '#shared/agent-usage/trae-usage'
import { createIncrementalNdjsonFramer } from '#shared/json-stream/main-process-ndjson-framer'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { resolveExecutableCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { isPlainRecord } from '#shared/validation/plain-record'

const unavailable: TraeUsage = { status: 'unavailable' }
const TOTAL_DEADLINE_MS = 15_000
const EXIT_GRACE_MS = 1_000
const FORCE_EXIT_MS = 3_000

function personalUsage(result: unknown): TraeUsage {
  if (!isPlainRecord(result)) {
    return unavailable
  }
  const plan = isPlainRecord(result.personalPlan) ? result.personalPlan : {}
  const byId = result.rateLimitsByLimitId
  const personal = isPlainRecord(byId) ? byId.trae_personal : undefined
  const fallback = result.rateLimits
  const limits = isPlainRecord(personal)
    ? personal
    : isPlainRecord(fallback) && fallback.limitId === 'trae_personal'
      ? fallback
      : undefined
  const credits = isPlainRecord(limits) && isPlainRecord(limits.credits) ? limits.credits : {}
  if (plan.type === 'unlimited' || credits.unlimited === true) {
    return { status: 'unlimited' }
  }
  const { balance } = credits
  if (typeof balance !== 'string' || !/^\d{1,20}(?:\.\d{1,12})?$/.test(balance)) {
    return unavailable
  }
  const percent = plan.remainingPercent
  return {
    status: 'available',
    balance,
    remainingPercent:
      typeof percent === 'number' && Number.isInteger(percent) && percent >= 0 && percent <= 100
        ? percent
        : undefined
  }
}

async function queryUsage(program: string, timeoutMs: number): Promise<TraeUsage> {
  if (activeChildExit) {
    await Promise.race([activeChildExit, new Promise((r) => setTimeout(r, FORCE_EXIT_MS))])
  }
  const child = spawnProcess({
    program,
    args: ['app-server', '--stdio'],
    cwd: homedir(),
    env: process.env,
    stdio: 'pipe'
  })
  const exited = new Promise<void>((resolve) => {
    child.once('close', () => resolve())
    child.once('error', () => resolve())
  })
  activeChildExit = exited
  void exited.finally(() => {
    if (activeChildExit === exited) {
      activeChildExit = null
    }
  })

  return new Promise((resolve) => {
    let expected = 1
    let outcome: TraeUsage = unavailable
    let done = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let giveUpTimer: ReturnType<typeof setTimeout> | undefined
    const deadline = setTimeout(fail, Math.max(1, timeoutMs))

    function finish(usage: TraeUsage): void {
      if (expected === 0) {
        return
      }
      outcome = usage
      expected = 0
      clearTimeout(deadline)
      child.stdin.end()
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL')
        }
      }, EXIT_GRACE_MS)
      giveUpTimer = setTimeout(complete, FORCE_EXIT_MS)
      killTimer.unref?.()
      giveUpTimer.unref?.()
    }

    function fail(): void {
      finish(unavailable)
    }

    function complete(): void {
      if (done) {
        return
      }
      done = true
      clearTimeout(deadline)
      if (killTimer) {
        clearTimeout(killTimer)
      }
      if (giveUpTimer) {
        clearTimeout(giveUpTimer)
      }
      resolve(outcome)
    }

    function send(method: string, id?: number, params?: unknown): void {
      if (expected === 0 || done) {
        return
      }
      child.stdin.write(`${JSON.stringify({ method, id, params })}\n`)
    }

    function receive(message: unknown): void {
      if (
        expected === 0 ||
        done ||
        !isPlainRecord(message) ||
        message.method ||
        message.id !== expected
      ) {
        return
      }
      const { result } = message
      if (message.error || !isPlainRecord(result)) {
        fail()
      } else if (expected === 1) {
        expected = 2
        send('initialized')
        send('account/read', 2, { refreshToken: false })
      } else if (expected === 2) {
        if (!isPlainRecord(result.account)) {
          finish(result.account === null ? null : unavailable)
          return
        }
        expected = 3
        send('account/rateLimits/read', 3)
      } else {
        finish(personalUsage(result))
      }
    }

    const framer = createIncrementalNdjsonFramer(receive, () => {}, { maxLineBytes: 256 * 1024 })
    // Hold the shared read slot until the child has actually exited so sessions cannot overlap.
    void exited.then(complete)
    child.stdin.on('error', fail)
    child.stderr.on('error', fail).resume()
    child.stdout
      .on('error', fail)
      .setEncoding('utf8')
      .on('data', (chunk: string) => framer.feed(chunk))
    send('initialize', 1, {
      clientInfo: { name: 'orca', title: 'Orca', version: '1.0' },
      capabilities: { experimentalApi: true }
    })
  })
}

let activeChildExit: Promise<void> | null = null
let pending: Promise<TraeUsage> | undefined

type LocatedTrae = { kind: 'found'; program: string } | { kind: 'missing' } | { kind: 'timeout' }

async function locateWithDeadline(deadlineAt: number): Promise<LocatedTrae> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      resolveExecutableCommandAsync(process.platform === 'win32' ? 'traex.exe' : 'traecli').then(
        (program): LocatedTrae => (program ? { kind: 'found', program } : { kind: 'missing' })
      ),
      new Promise<LocatedTrae>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), Math.max(1, deadlineAt - Date.now()))
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

export async function readTraeUsage(getSettings: () => GlobalSettings): Promise<TraeUsage> {
  const enabled = () => isTuiAgentEnabled('trae', getSettings().disabledTuiAgents)
  if (!enabled()) {
    return null
  }
  const deadlineAt = Date.now() + TOTAL_DEADLINE_MS
  pending ??= locateWithDeadline(deadlineAt)
    .then((located) => {
      if (located.kind === 'missing') {
        return null
      }
      if (located.kind === 'timeout') {
        return unavailable
      }
      return enabled() ? queryUsage(located.program, deadlineAt - Date.now()) : null
    })
    .catch(() => unavailable)
    .finally(() => {
      pending = undefined
    })
  return pending
}
