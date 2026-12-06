import { existsSync, readFileSync } from 'node:fs'
import type { CommandHandler } from '../dispatch/dispatch'
import { parseRootJson, runLocal, runRootScript } from './host-root'

const GIB = 1024 ** 3
const MIN_AVAILABLE_BYTES = 2 * GIB
const MIN_AVAILABLE_SHARE = 0.15
const MIN_DISK_FREE_SHARE = 0.2
const FAIL_DISK_FREE_SHARE = 0.1

type Verdict = 'ok' | 'warn' | 'fail'
type Memory = { available: number; total: number }
type Disk = { available: number; total: number; freeShare: number }

export const HOST_DOCTOR_HANDLER: CommandHandler = async ({ json }) => {
  const memory = readMemory()
  const disk = readDisk()
  const failedUnits = failedSystemdUnits()
  const rebootPackages = readRebootPackages()
  const lease = readLease()

  const problems = [
    ...memoryProblems(memory),
    ...diskProblems(disk),
    ...(failedUnits.length > 0
      ? [`${failedUnits.length} failed systemd unit(s): ${failedUnits.join(', ')}`]
      : []),
    ...(rebootPackages !== null ? [rebootLine(rebootPackages)] : []),
    ...(lease.phase === 'cooldown' ? ['a memory lease is in cooldown'] : []),
    ...(lease.phase === 'unavailable'
      ? [`warn: memory lease unreadable: ${lease.note ?? 'no answer'}`]
      : [])
  ]
  const fatal = problems.some((problem) => problem.startsWith('fail:'))
  const verdict: Verdict = fatal ? 'fail' : problems.length > 0 ? 'warn' : 'ok'

  if (json) {
    console.log(
      JSON.stringify(
        {
          ok: verdict !== 'fail',
          verdict,
          memory: memory ? { available_bytes: memory.available, total_bytes: memory.total } : null,
          disk: disk
            ? {
                available_bytes: disk.available,
                total_bytes: disk.total,
                free_share: round(disk.freeShare)
              }
            : null,
          failed_units: failedUnits,
          reboot_required: rebootPackages !== null,
          reboot_packages: rebootPackages ?? [],
          lease,
          problems
        },
        null,
        2
      )
    )
  } else {
    console.log(`verdict: ${verdict}`)
    console.log(
      memory
        ? `memory: ${gib(memory.available)} available of ${gib(memory.total)}`
        : 'memory: /proc/meminfo unreadable'
    )
    console.log(
      disk
        ? `disk /: ${gib(disk.available)} available of ${gib(disk.total)} (${Math.round(disk.freeShare * 100)}% free)`
        : 'disk /: df unreadable'
    )
    console.log(`failed units: ${failedUnits.length === 0 ? 'none' : failedUnits.join(', ')}`)
    if (rebootPackages !== null) {
      console.log(rebootLine(rebootPackages).replace('a reboot is required', 'reboot required'))
    }
    const left = lease.remaining_seconds === undefined ? '' : `, ${lease.remaining_seconds}s left`
    const note = lease.note === undefined ? '' : ` (${lease.note})`
    console.log(`memory lease: ${lease.phase}${left}${note}`)
    for (const problem of problems) {
      console.log(`- ${problem}`)
    }
  }

  if (fatal) {
    process.exitCode = 1
  }
}

function rebootLine(packages: readonly string[]): string {
  const list = packages.length > 0 ? ` for: ${packages.join(', ')}` : ''
  return `a reboot is required${list}`
}

function readMemory(): Memory | null {
  try {
    const text = readFileSync('/proc/meminfo', 'utf8')
    const total = meminfoField(text, 'MemTotal')
    const available = meminfoField(text, 'MemAvailable')
    return total === null || available === null ? null : { available, total }
  } catch {
    return null
  }
}

function meminfoField(text: string, key: string): number | null {
  const match = new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(text)
  return match ? Number(match[1]) * 1024 : null
}

function readDisk(): Disk | null {
  const line = runLocal('df', ['-P', '-B1', '/'], 30_000).stdout.split('\n')[1]
  const parts = line === undefined ? [] : line.split(/\s+/)
  const total = Number(parts[1])
  const available = Number(parts[3])
  if (!Number.isFinite(total) || !Number.isFinite(available) || total <= 0) {
    return null
  }
  return { available, total, freeShare: available / total }
}

function failedSystemdUnits(): string[] {
  return runLocal('systemctl', ['--failed', '--no-legend', '--plain'], 30_000)
    .stdout.split('\n')
    .map((line) => line.trim().split(/\s+/)[0] ?? '')
    .filter((unit) => unit !== '')
}

// Null means no reboot is pending; an empty list means one is pending without a package list.
function readRebootPackages(): string[] | null {
  if (!existsSync('/var/run/reboot-required')) {
    return null
  }
  try {
    return readFileSync('/var/run/reboot-required.pkgs', 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch {
    return []
  }
}

type Lease = { phase: string; remaining_seconds?: number; note?: string }

function readLease(): Lease {
  const run = runRootScript('memory-burst', false)
  const state = parseRootJson(run)
  if (!state) {
    const note = run.stderr.trim() || run.stdout.trim()
    return note === '' ? { phase: 'unavailable' } : { phase: 'unavailable', note }
  }
  const phase = typeof state.phase === 'string' ? state.phase : 'unavailable'
  const remaining =
    typeof state.remaining_seconds === 'number' ? state.remaining_seconds : undefined
  return remaining === undefined ? { phase } : { phase, remaining_seconds: remaining }
}

function memoryProblems(memory: Memory | null): string[] {
  if (!memory) {
    return ['warn: /proc/meminfo unreadable']
  }
  if (memory.available < MIN_AVAILABLE_BYTES) {
    return [`fail: only ${gib(memory.available)} of memory available`]
  }
  const share = memory.available / memory.total
  if (share < MIN_AVAILABLE_SHARE) {
    return [`warn: memory is ${Math.round(share * 100)}% available`]
  }
  return []
}

function diskProblems(disk: Disk | null): string[] {
  if (!disk) {
    return ['warn: df unreadable']
  }
  if (disk.freeShare < FAIL_DISK_FREE_SHARE) {
    return [`fail: / has ${Math.round(disk.freeShare * 100)}% free`]
  }
  if (disk.freeShare < MIN_DISK_FREE_SHARE) {
    return [`warn: / has only ${Math.round(disk.freeShare * 100)}% free`]
  }
  return []
}

function gib(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
