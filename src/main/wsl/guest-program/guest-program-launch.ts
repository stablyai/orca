/** Starts a relay on the guest helpers when they are installed, and goes back to today's command when they fail. */
import type { GuestHelperName } from '../../../shared/runtime/guest-program'
import { guestHelpersSelection } from '../../bun-runtime/linux-server-selection'
import { findGuestHelpers, removeAllGuestHelpers } from './guest-program-delivery'
import type { GuestHelpersChild, GuestHelpersHost } from './guest-program-host'
import { prepareGuestHelpersInBackground } from './guest-program-host-install'
import {
  afterHungGuestHelperCommand,
  GUEST_HELPERS_STARTED,
  guestHelperCommand
} from './guest-program-host-scripts'
import { trackGuestHelperOnce } from './guest-program-telemetry'

/** Counts from the program's start, not the distro's. It is normally ready in under 0.1 s, and hooks wait meanwhile. */
const START_LIMIT_MS = 2_000
const MAX_PRELUDE_CHARS = 64 * 1024

export type GuestHelperLaunch = {
  /** The command for the next attempt, given today's. */
  command(today: string): string
  /** Call right after the spawn, before anything else reads stdout. */
  watch(child: Pick<GuestHelpersChild, 'stdout' | 'kill' | 'on'>): void
  /** The relay said it is ready. */
  ready(): void
  /** The attempt ended before that. True when the program is to blame, so today's command is worth a try. */
  fellBack(code: number | null): boolean
  /** Today's command found no Node there, so only the program can run this relay. */
  noNode(): void
}

/** `pid` is the program's; null means today's command ran. */
type Attempt = { pid: number | null; ready: boolean; startedAt: number; stop: () => void }

/** Helpers that failed on a host stay on today's command there until the app restarts. */
const failed = new Set<string>()

/** Null, without a wait, when the switch is off. */
export function startGuestHelperLaunch(
  host: GuestHelpersHost,
  helper: GuestHelperName
): Promise<GuestHelperLaunch> | null {
  const selection = guestHelpersSelection()
  if (selection === 'leave') {
    void removeAllGuestHelpers().catch(() => {})
  }
  return selection === 'on' ? createLaunch(host, helper) : null
}

async function createLaunch(
  host: GuestHelpersHost,
  helper: GuestHelperName
): Promise<GuestHelperLaunch> {
  const failedKey = `${host.key}\0${helper}`
  const file = await findGuestHelpers()
  let hungPid: number | null = null
  let attempt: Attempt | null = null

  const fail = (
    reason: 'start_failed' | 'start_timeout' | 'crashed',
    code: number | null
  ): void => {
    failed.add(failedKey)
    console.warn(
      `[guest-helpers] ${helper} ${reason} (code ${String(code)}); using the current one`
    )
    trackGuestHelperOnce(host.key, {
      phase: 'fell_back',
      host: host.kind,
      helper,
      reason,
      ...(code === null ? {} : { exit_code: code })
    })
  }

  return {
    command: (today) => {
      const common = { homeDir: host.homeDir, fallback: today }
      if (!file) {
        return today
      }
      if (!failed.has(failedKey)) {
        return guestHelperCommand({ ...common, file, helper })
      }
      return hungPid === null
        ? today
        : afterHungGuestHelperCommand({ ...common, file, pid: hungPid })
    },
    watch: (child) => {
      let prelude = ''
      let timer: ReturnType<typeof setTimeout> | undefined
      const current: Attempt = {
        pid: null,
        ready: false,
        startedAt: performance.now(),
        stop: () => {
          clearTimeout(timer)
          child.stdout.off('data', onStdout)
        }
      }
      const onStdout = (chunk: Buffer): void => {
        prelude = (prelude + chunk.toString('latin1')).slice(-MAX_PRELUDE_CHARS)
        const match = GUEST_HELPERS_STARTED.exec(prelude)
        if (!match) {
          return
        }
        current.pid = Number(match[1])
        child.stdout.off('data', onStdout)
        timer = setTimeout(() => {
          hungPid = current.pid
          child.kill()
        }, START_LIMIT_MS)
      }
      attempt = current
      child.stdout.on('data', onStdout)
      child.on('close', (code) => {
        current.stop()
        if (current.ready && current.pid !== null && code !== null && code !== 0) {
          // A distro that the user stopped also ends it with a code.
          void host
            .mayRun()
            .then((isUp) => {
              if (isUp) {
                fail('crashed', code)
              }
            })
            .catch(() => {})
        }
      })
    },
    ready: () => {
      if (!attempt) {
        return
      }
      attempt.ready = true
      attempt.stop()
      const usesProgram = attempt.pid !== null
      trackGuestHelperOnce(host.key, {
        phase: 'started',
        host: host.kind,
        helper,
        runtime: usesProgram ? 'bun' : 'current',
        start_ms: Math.round(performance.now() - attempt.startedAt)
      })
      if (!usesProgram && !failed.has(failedKey)) {
        prepareGuestHelpersInBackground(host)
      }
    },
    fellBack: (code) => {
      attempt?.stop()
      if (!attempt || attempt.pid === null) {
        return false
      }
      if (hungPid === null) {
        fail('start_failed', code)
      } else {
        fail('start_timeout', null)
      }
      return true
    },
    noNode: () => prepareGuestHelpersInBackground(host)
  }
}
