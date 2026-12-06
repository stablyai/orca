import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  isRecord,
  parseRootJson,
  reportRootFailure,
  runRootScript,
  type RootRun
} from './host-root'

// The root entry passes no arguments, so a long lease carries its seconds in this file.
export const HOST_MEM_REQUEST_FILE = join(
  process.env.AGENTS_HOME || homedir(),
  '.config/orca/host-mem-request.json'
)

const GIB = 1024 ** 3
const MIN_SECONDS = 60
const MAX_SECONDS = 24 * 60 * 60

export const HOST_MEM_HANDLERS: Record<string, CommandHandler> = {
  'host mem': async ({ json }) => show(runRootScript('memory-burst', false), json),
  'host mem burst': async ({ json }) => show(runRootScript('memory-burst', true), json),
  'host mem revert': async ({ json }) => show(runRootScript('memory-burst-rollback', true), json),
  'host mem hold': async ({ flags, json }) => {
    const rawFor = flags.get('for')
    const rawUntil = flags.get('until')
    const parsed = parseHoldSeconds(
      typeof rawFor === 'string' ? rawFor : undefined,
      typeof rawUntil === 'string' ? rawUntil : undefined
    )
    if ('error' in parsed) {
      console.error(parsed.error)
      process.exitCode = 2
      return
    }
    try {
      mkdirSync(dirname(HOST_MEM_REQUEST_FILE), { recursive: true })
      writeFileSync(HOST_MEM_REQUEST_FILE, `${parsed.seconds}\n`, { mode: 0o600 })
      chmodSync(HOST_MEM_REQUEST_FILE, 0o600)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`cannot write ${HOST_MEM_REQUEST_FILE}: ${message}`)
      process.exitCode = 1
      return
    }
    try {
      show(runRootScript('memory-hold', true), json)
    } finally {
      rmSync(HOST_MEM_REQUEST_FILE, { force: true })
    }
  }
}

export function parseHoldSeconds(
  rawFor: string | undefined,
  rawUntil: string | undefined,
  now = Date.now()
): { seconds: number } | { error: string } {
  if (rawFor && rawUntil) {
    return { error: 'use either --for or --until, not both' }
  }
  if (!rawFor && !rawUntil) {
    return { error: 'a hold needs --for <30m|2h> or --until <HH:MM>' }
  }
  if (rawUntil) {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(rawUntil.trim())
    if (!match) {
      return { error: `--until expects HH:MM, got ${rawUntil}` }
    }
    const target = new Date(now)
    target.setHours(Number(match[1]), Number(match[2]), 0, 0)
    if (target.getTime() <= now) {
      target.setDate(target.getDate() + 1)
    }
    return bounds(Math.round((target.getTime() - now) / 1000))
  }
  const text = (rawFor ?? '').trim()
  const match = /^(\d{1,3})\s*([mh])?$/i.exec(text)
  if (!match) {
    return { error: `--for expects minutes or m/h, e.g. 90m or 12h, got ${text}` }
  }
  const unit = (match[2] ?? 'm').toLowerCase()
  return bounds(Number(match[1]) * (unit === 'h' ? 3600 : 60))
}

function bounds(seconds: number): { seconds: number } | { error: string } {
  if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) {
    return { error: `hold must last ${MIN_SECONDS}s..${MAX_SECONDS / 3600}h, got ${seconds}s` }
  }
  return { seconds }
}

function show(run: RootRun, json: boolean): void {
  if (run.code !== 0) {
    reportRootFailure(run, json)
    return
  }
  const state = parseRootJson(run)
  if (!state) {
    console.log(run.stdout.trim())
    return
  }
  console.log(json ? JSON.stringify(state, null, 2) : formatLease(state))
}

function formatLease(state: Record<string, unknown>): string {
  const lines = [`phase: ${String(state.phase)}`]
  pushLimit(
    lines,
    'high',
    nestedNumber(state.effective, 'high'),
    nestedNumber(state.before, 'high')
  )
  pushLimit(lines, 'max', nestedNumber(state.effective, 'max'), nestedNumber(state.before, 'max'))

  const current = nestedNumber(state, 'current')
  if (current !== null) {
    lines.push(`current: ${gib(current)}`)
  }
  const duration = nestedNumber(state, 'duration')
  if (duration !== null) {
    lines.push(`duration: ${span(duration)}`)
  }
  const remaining = nestedNumber(state, 'remaining_seconds')
  if (remaining !== null && state.identity_matches !== false) {
    lines.push(`expires in: ${span(remaining)}`)
  }
  const cooldown = nestedNumber(state, 'cooldown_remaining_seconds')
  if (cooldown !== null && cooldown > 0) {
    lines.push(`cooldown: ${span(cooldown)}`)
    lines.push('a new lease is refused until the cooldown ends')
  }
  if (typeof state.timer === 'string') {
    lines.push(
      `restore timer: ${state.timer} (${state.timer_active === true ? 'armed' : 'NOT armed'})`
    )
  }
  if (Array.isArray(state.drift) && state.drift.length > 0) {
    lines.push(`admin drift, left alone: ${state.drift.join(', ')}`)
  }
  if (state.identity_matches === false) {
    lines.push('the worker cgroup is not the one this lease was taken on')
  }
  if (typeof state.waiting_for === 'string') {
    lines.push(`waiting for ${state.waiting_for} to drain before the hard limit returns`)
  }
  return lines.join('\n')
}

function pushLimit(
  lines: string[],
  key: string,
  effective: number | null,
  baseline: number | null
): void {
  if (effective === null) {
    return
  }
  const was = baseline === null ? '' : ` (baseline ${gib(baseline)})`
  lines.push(`${key}: ${gib(effective)}${was}`)
}

// A missing key or a non-number both mean the field is absent.
function nestedNumber(bag: unknown, key: string): number | null {
  const value = isRecord(bag) ? bag[key] : undefined
  return typeof value === 'number' ? value : null
}

function gib(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`
}

function span(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  return minutes > 0 ? `${minutes}m` : `${seconds}s`
}
