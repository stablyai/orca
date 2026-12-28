import { homedir } from 'node:os'
import { spawnProcess } from '@orca/process-host'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TraeUsage } from '#shared/agent-usage/trae-usage'
import { createIncrementalNdjsonFramer } from '#shared/json-stream/main-process-ndjson-framer'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { resolveExecutableCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { isPlainRecord } from '#shared/validation/plain-record'

const unavailable: TraeUsage = { status: 'unavailable' }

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

async function queryUsage(program: string): Promise<TraeUsage> {
  const child = spawnProcess({
    program,
    args: ['app-server', '--stdio'],
    cwd: homedir(),
    env: process.env,
    stdio: 'pipe'
  })
  return new Promise((resolve) => {
    let expected = 1
    const deadline = setTimeout(fail, 15_000)
    function fail(): void {
      finish(unavailable)
    }
    function finish(usage: TraeUsage): void {
      if (!expected) {
        return
      }
      expected = 0
      clearTimeout(deadline)
      child.stdin.end()
      if (child.exitCode === null && child.signalCode === null) {
        const stop = setTimeout(() => child.kill(), 1000)
        stop.unref()
        child.once('close', () => clearTimeout(stop))
      }
      resolve(usage)
    }
    function send(method: string, id?: number, params?: unknown): void {
      child.stdin.write(`${JSON.stringify({ method, id, params })}\n`)
    }
    function receive(message: unknown): void {
      if (!expected || !isPlainRecord(message) || message.method || message.id !== expected) {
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
    child.on('error', fail)
    child.once('close', fail)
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

let pending: Promise<TraeUsage> | undefined

export async function readTraeUsage(getSettings: () => GlobalSettings): Promise<TraeUsage> {
  const enabled = () => isTuiAgentEnabled('trae', getSettings().disabledTuiAgents)
  if (!enabled()) {
    return null
  }
  pending ??= resolveExecutableCommandAsync(process.platform === 'win32' ? 'traex.exe' : 'traecli')
    .then((program) => (program && enabled() ? queryUsage(program) : null))
    .catch(() => unavailable)
    .finally(() => {
      pending = undefined
    })
  return pending
}
