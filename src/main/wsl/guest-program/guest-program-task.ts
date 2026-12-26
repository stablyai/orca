/** Runs a one-shot task on the guest helpers when they are installed, and says when today's command may run instead. */
import {
  GUEST_READER_NAME,
  GUEST_TASK_RUNNING,
  isGuestHistoryTask,
  type GuestTaskName
} from '#shared/runtime/guest-program'
import { guestHelpersSelection } from '../../bun-runtime/linux-server-selection'
import {
  findGuestHelpers,
  removeUnwantedGuestHelpers,
  type GuestHelpersFile
} from './guest-program-delivery'
import { createGuestHistoryRun, type GuestRunOutcome } from './guest-program-history-runs'
import type { GuestHelpersHost } from './guest-program-host'
import {
  hasGuestHelpers,
  prepareGuestHelpersInBackground,
  runOnHost
} from './guest-program-host-install'
import {
  endGuestTaskScript,
  GUEST_HELPERS_ABSENT_EXIT_CODE,
  GUEST_HELPERS_STARTED,
  guestTaskScript
} from './guest-program-host-scripts'
import { trackGuestHelperOnce } from './guest-program-telemetry'

/** From the program's start to the task's first line, normally under 0.1 s. */
const START_LIMIT_MS = 2_000
const MAX_PRELUDE_CHARS = 64 * 1024

/** Tasks that failed on a host stay on today's command there until the app restarts. */
const failed = new Set<string>()
/** Hosts that lacked the program, so a task does not look for it again before an install. */
const absent = new Set<string>()

export type GuestTaskAttempt = {
  /** For `sh -c`; the task's own arguments follow as `$1` and up. */
  script: string
  /** Every stdout chunk of the run. */
  read(chunk: Buffer | string): void
  /**
   * After the run ended. `untouched`: the task's own code never ran and never will, so today's
   * command is safe. `finished`: it ran, well or not. `unknown`: it may still be running.
   */
  end(run: { code: number | null; ok: boolean }): Promise<GuestRunOutcome>
}

export type GuestTaskLaunch = {
  /** Null when today's command has to run. `stop` ends a hung start. */
  attempt(stop: () => void): GuestTaskAttempt | null
  /** Today's command did the task. */
  usedCurrent(run: { ok: boolean; durationMs: number }): void
}

/** Null, without a wait, when the switch is off. */
export function startGuestTask(
  host: GuestHelpersHost,
  task: GuestTaskName
): Promise<GuestTaskLaunch> | null {
  const selection = guestHelpersSelection(task)
  if (selection === 'leave') {
    removeUnwantedGuestHelpers()
  }
  return selection === 'on' ? createLaunch(host, task) : null
}

/** The reader broke after its check passed: the host's next check is skipped, so reads go back to Node. */
export async function failGuestReader(
  host: GuestHelpersHost,
  reason: 'crashed' | 'timed_out',
  code: number | null
): Promise<boolean> {
  // A distro that the user stopped also ends its reader.
  if (!(await host.mayRun().catch(() => false))) {
    return false
  }
  failed.add(`${host.key}\0opencode-reader-check`)
  console.warn(`[guest-helpers] ${GUEST_READER_NAME} ${reason} (code ${String(code)}); using Node`)
  trackGuestHelperOnce(host.key, {
    phase: 'fell_back',
    host: host.kind,
    helper: GUEST_READER_NAME,
    reason,
    ...(code === null ? {} : { exit_code: code })
  })
  return true
}

async function createLaunch(host: GuestHelpersHost, task: GuestTaskName): Promise<GuestTaskLaunch> {
  const file = await findGuestHelpers()
  const failedKey = `${host.key}\0${task}`
  return {
    attempt: (stop) => {
      if (!file || failed.has(failedKey) || (absent.has(host.key) && !hasGuestHelpers(host))) {
        return null
      }
      return createAttempt({ host, task, file, failedKey, stop })
    },
    usedCurrent: ({ ok, durationMs }) => {
      trackGuestHelperOnce(host.key, {
        phase: 'task',
        host: host.kind,
        helper: task,
        runtime: 'current',
        ok,
        duration_ms: Math.round(durationMs)
      })
      if (!failed.has(failedKey)) {
        prepareGuestHelpersInBackground(host)
      }
    }
  }
}

function createAttempt(options: {
  host: GuestHelpersHost
  task: GuestTaskName
  file: GuestHelpersFile
  failedKey: string
  stop: () => void
}): GuestTaskAttempt {
  const { host, task, file, failedKey, stop } = options
  const startedAt = performance.now()
  const historyRun = isGuestHistoryTask(task) ? createGuestHistoryRun(host, file, task) : null
  let prelude = ''
  let pid: number | null = null
  let isRunning = false
  let hung = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const fail = (
    reason: 'start_failed' | 'start_timeout' | 'crashed' | 'task_failed',
    code: number | null
  ): void => {
    failed.add(failedKey)
    console.warn(`[guest-helpers] ${task} ${reason} (code ${String(code)}); using the current one`)
    trackGuestHelperOnce(host.key, {
      phase: 'fell_back',
      host: host.kind,
      helper: task,
      reason,
      ...(code === null ? {} : { exit_code: code })
    })
  }

  const endTask = async (taskPid: number): Promise<boolean> => {
    if (!(await host.mayRun().catch(() => false))) {
      return false
    }
    const script = endGuestTaskScript(host.homeDir, file, taskPid)
    const ended = await runOnHost(host, script).catch(() => null)
    return ended?.code === 0
  }

  const trackRun = (ok: boolean): void =>
    trackGuestHelperOnce(host.key, {
      phase: 'task',
      host: host.kind,
      helper: task,
      runtime: 'bun',
      ok,
      duration_ms: Math.round(performance.now() - startedAt)
    })

  /** Output can be lost with wsl.exe, so only the claim says what a failed history run did. */
  const endFailedHistoryRun = async (
    settle: (code: number | null) => Promise<GuestRunOutcome>,
    code: number | null
  ): Promise<GuestRunOutcome> => {
    const outcome = await settle(code)
    if (outcome === 'untouched') {
      if (code === GUEST_HELPERS_ABSENT_EXIT_CODE) {
        absent.add(host.key)
      } else if (pid !== null) {
        fail(hung ? 'start_timeout' : 'start_failed', hung ? null : code)
      }
      return outcome
    }
    // A distro that the user stopped also ends its tasks.
    if (await host.mayRun().catch(() => false)) {
      trackRun(false)
      fail(code === 0 ? 'task_failed' : 'crashed', code)
    }
    return outcome
  }

  return {
    script: historyRun?.script ?? guestTaskScript({ homeDir: host.homeDir, file, task }),
    read: (chunk) => {
      if (isRunning) {
        return
      }
      prelude = (prelude + chunk.toString('latin1')).slice(-MAX_PRELUDE_CHARS)
      if (pid === null) {
        const match = GUEST_HELPERS_STARTED.exec(prelude)
        if (!match) {
          return
        }
        pid = Number(match[1])
        timer = setTimeout(() => {
          hung = true
          stop()
        }, START_LIMIT_MS)
      }
      if (prelude.includes(`${GUEST_TASK_RUNNING}\n`)) {
        isRunning = true
        clearTimeout(timer)
      }
    },
    end: async ({ code, ok }) => {
      clearTimeout(timer)
      if (historyRun && !(ok && isRunning)) {
        return endFailedHistoryRun(historyRun.settle, code)
      }
      if (pid === null) {
        if (code === GUEST_HELPERS_ABSENT_EXIT_CODE) {
          absent.add(host.key)
        }
        return code === null ? 'unknown' : 'untouched'
      }
      if (isRunning) {
        trackRun(ok)
        // A distro that the user stopped also ends its tasks.
        if (!ok && (await host.mayRun().catch(() => false))) {
          fail(code === 0 ? 'task_failed' : 'crashed', code)
        }
        if (code === null) {
          return 'unknown'
        }
        // A lost wsl.exe also reports a code, while the task may still run in the distro.
        return ok || code === 0 || (await endTask(pid)) ? 'finished' : 'unknown'
      }
      fail(hung ? 'start_timeout' : 'start_failed', hung ? null : code)
      if (!hung && code !== null) {
        return 'untouched'
      }
      return (await endTask(pid)) ? 'untouched' : 'unknown'
    }
  }
}
