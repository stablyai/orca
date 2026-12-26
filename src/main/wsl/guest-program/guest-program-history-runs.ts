/** Proves that a run which moves conversations has ended before another one may start on its host. */
import { randomUUID } from 'node:crypto'
import {
  GUEST_RUN_REFUSED_EXIT_CODE,
  type GuestHistoryTaskName
} from '#shared/runtime/guest-program'
import type { GuestHelpersFile } from './guest-program-delivery'
import type { GuestHelpersHost } from './guest-program-host'
import { runOnHost } from './guest-program-host-install'
import {
  endGuestHistoryTaskScript,
  GUEST_HELPERS_ABSENT_EXIT_CODE,
  GUEST_RUN_ENDED,
  GUEST_RUN_NEVER_BEGAN,
  guestHistoryTaskScript
} from './guest-program-host-scripts'

export type GuestRunOutcome = 'untouched' | 'finished' | 'unknown'

export type GuestHistoryRun = {
  script: string
  /** After a run that gave no answer; its exit code may be wsl.exe's own. */
  settle(code: number | null): Promise<GuestRunOutcome>
}

/** Per host: runs that could not be proven to have ended, such as when the distro did not answer. */
const unproven = new Map<string, Set<() => Promise<GuestRunOutcome>>>()

/** Throws while an earlier run may still be alive on this host. */
export async function endUnprovenHistoryRuns(host: GuestHelpersHost): Promise<void> {
  for (const end of unproven.get(host.key) ?? []) {
    if ((await end()) === 'unknown') {
      throw new Error('An earlier account history run may still be active in this distro')
    }
  }
}

export function createGuestHistoryRun(
  host: GuestHelpersHost,
  file: GuestHelpersFile,
  task: GuestHistoryTaskName
): GuestHistoryRun {
  const run = { homeDir: host.homeDir, file, task, token: randomUUID() }
  const end = async (): Promise<GuestRunOutcome> => {
    const outcome = await endRun(host, endGuestHistoryTaskScript(run))
    const waiting = unproven.get(host.key) ?? new Set()
    if (outcome === 'unknown') {
      waiting.add(end)
    } else {
      waiting.delete(end)
    }
    unproven.set(host.key, waiting)
    return outcome
  }
  return {
    script: guestHistoryTaskScript(run),
    settle: async (code) =>
      code === GUEST_HELPERS_ABSENT_EXIT_CODE || code === GUEST_RUN_REFUSED_EXIT_CODE
        ? 'untouched'
        : end()
  }
}

async function endRun(host: GuestHelpersHost, script: string): Promise<GuestRunOutcome> {
  if (!(await host.mayRun().catch(() => false))) {
    return 'unknown'
  }
  const ended = await runOnHost(host, script).catch(() => null)
  if (ended?.code === GUEST_RUN_NEVER_BEGAN) {
    return 'untouched'
  }
  return ended?.code === GUEST_RUN_ENDED ? 'finished' : 'unknown'
}
