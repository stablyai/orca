/**
 * Readies a distro's WSL host for an automatic move step, never booting the distro:
 * only a distro the running-distro read confirms gets its host connected, or added for a bridge
 * user who never added one. A failed read proves nothing, so it never counts as stopped.
 */
import {
  readSettledConfirmedRunningWslDistros,
  type WslDistroRunningState,
  type WslRunningDistrosRead
} from '../../../wsl/discovery/wsl-background-distro-gate'
import { confirmWslDistroRunsPastDeath } from '../../../wsl/orcad/wsl-orcad-background-death-check'
import { errorMessage } from '#shared/errors/error-message'
import type {
  WslHostFailedStep,
  WslHostFailureReason,
  WslHostHang,
  WslHostWslError,
  WslSharedServerKind
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import {
  failedStepOf,
  wslHostAddFailureReason
} from '../../../wsl/host-lifecycle/wsl-host-failure-note'
import {
  sleptDuringWslHostSetUp,
  wslHostFailureReason,
  wslHostFailureDetails
} from '../../../wsl/host-lifecycle/setup-failures/wsl-host-failure-reason'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslMoveHostReadiness } from '../orchestration/wsl-move-orchestrator-ports'

export type WslMoveHostReadinessDeps = {
  /** Defaults to the gate's settled read, begun now: after a stop, a kept list would hide a later start. */
  readRunningDistros?: (distro: string) => Promise<WslRunningDistrosRead>
  /** Whether the distro still runs after a set-up that failed at `failedAt`; never boots it. */
  runsPastFailure?: (distro: string, failedAt: number) => Promise<WslDistroRunningState>
  isHostReady: (distro: string) => boolean
  /** A Remove that could not prove the server stopped; such a host is never touched. */
  removalPending: (distro: string) => boolean | Promise<boolean>
  hasHost: (distro: string) => boolean | Promise<boolean>
  /** The user keeps this host disconnected: an automatic step leaves it so. */
  keptDisconnected: (distro: string) => boolean | Promise<boolean>
  /** Connects an added host; called only for a confirmed-running distro, and never to boot it. */
  connect: (distro: string, request: { noBoot: true; background: true }) => Promise<void>
  /** Adds a host without starting a stopped distro. */
  add: (distro: string) => Promise<WslHostAddResult>
}

export async function prepareWslMoveHost(
  deps: WslMoveHostReadinessDeps,
  distro: string,
  /** False once the user declined the distro (a Remove, a release) during the waits here. */
  stillWanted: () => boolean = () => true,
  connectOnly = false
): Promise<WslMoveHostReadiness> {
  if (await deps.removalPending(distro)) {
    return 'failed'
  }
  const readRunning =
    deps.readRunningDistros ??
    ((target) => readSettledConfirmedRunningWslDistros(target, performance.now()))
  const runsPastFailure =
    deps.runsPastFailure ??
    ((target, failedAt) =>
      confirmWslDistroRunsPastDeath(target, failedAt, { retryUnverifiable: true }))
  const running = await readRunning(distro).catch((): WslRunningDistrosRead => ({
    status: 'unavailable'
  }))
  if (running.status !== 'confirmed') {
    return 'unverifiable'
  }
  const key = wslMoveJournalKey(distro)
  if (!running.distros.some((candidate) => wslMoveJournalKey(candidate) === key)) {
    // `not-running` is checked again; a host the user keeps disconnected has nothing to wait for.
    const leftAlone = (await deps.hasHost(distro)) && (await deps.keptDisconnected(distro))
    return leftAlone ? 'kept-disconnected' : 'not-running'
  }
  if (deps.isHostReady(distro)) {
    return 'ready'
  }
  // Re-read after the running-distro await: a Remove may have started, or finished, meanwhile.
  if ((await deps.removalPending(distro)) || !stillWanted()) {
    return 'failed'
  }
  const failed = async (
    reason: WslHostFailureReason,
    setupError: string | undefined,
    at: WslHostFailedAt
  ): Promise<WslMoveHostReadiness> => {
    const readiness = setupReadiness(reason, setupError, at)
    const failedItself = setupError === undefined || NO_STOP.has(reason)
    if (typeof readiness === 'string' || failedItself || NOT_TRIED_AGAIN.has(reason)) {
      return readiness
    }
    // A stop looks like any failed command: `wsl --terminate` ends one with a plain exit code 1.
    const state = await runsPastFailure(distro, performance.now()).catch(() => 'unverifiable')
    // The read can take seconds: the user may have declined or disconnected the host meanwhile.
    if (!stillWanted() || (await deps.removalPending(distro))) {
      return 'failed'
    }
    if (await deps.keptDisconnected(distro)) {
      return 'kept-disconnected'
    }
    // A proven stop goes first; a WSL that doesn't answer yet is normal right after a sleep.
    if (state !== 'stopped' && sleptDuringWslHostSetUp(at.hang)) {
      return { ...readiness, slept: true }
    }
    return state === 'running' ? readiness : { ...readiness, maybeStopped: true }
  }
  try {
    if (await deps.hasHost(distro)) {
      if (await deps.keptDisconnected(distro)) {
        return 'kept-disconnected'
      }
      if (!stillWanted()) {
        return 'failed'
      }
      // The list may have gone stale since: a stopped distro must fail the step, not boot.
      // An automatic step, not the user's: it respects a held lasting launch refusal.
      await deps.connect(distro, { noBoot: true, background: true })
    } else if (connectOnly || !stillWanted()) {
      return 'failed'
    } else {
      const added = await deps.add(distro)
      if (!added.ok) {
        const reason = wslHostAddFailureReason(added)
        // Its steps ask the user to act, so they start with where the projects are.
        const message = `${reason === 'leftover_server' ? 'Nothing was moved. ' : ''}${added.message}`
        // The other refusals stand until the user changes something.
        const tried = added.kind === 'failed' || added.kind === 'deferred'
        return stillWanted()
          ? await failed(reason, tried ? message : undefined, {
              step: added.failedStep,
              hang: added.hang,
              wslError: added.wslError,
              sharedServer: added.sharedServer
            })
          : 'failed'
      }
    }
  } catch (error) {
    if (!stillWanted() || (await deps.removalPending(distro))) {
      return 'failed'
    }
    return (await deps.keptDisconnected(distro))
      ? 'kept-disconnected'
      : failed(wslHostFailureReason(error), errorMessage(error), {
          step: failedStepOf(error).failedStep,
          ...wslHostFailureDetails(error)
        })
  }
  // Tried again and counted like a failed set-up: nothing else wakes the move.
  return deps.isHostReady(distro)
    ? 'ready'
    : { failed: 'no_answer', setupError: 'The WSL host connected but did not become ready.' }
}

/** What a running distro or Orca itself answered: no stop looks like these. */
const NO_STOP: ReadonlySet<WslHostFailureReason> = new Set([
  'disk',
  'update_waiting',
  'server_files_missing',
  'ssh_managed',
  'already_added',
  'distro_replaced'
])

/** Ended by the user or a quit, or only a change by the user can help. */
const NOT_TRIED_AGAIN: ReadonlySet<WslHostFailureReason> = new Set([
  'interrupted',
  'switched_off',
  'no_host',
  'distro_missing'
])

type WslHostFailedAt = {
  step?: WslHostFailedStep
  hang?: WslHostHang
  wslError?: WslHostWslError
  sharedServer?: WslSharedServerKind
}

function setupReadiness(
  reason: WslHostFailureReason,
  setupError: string | undefined,
  { step, hang, wslError, sharedServer }: WslHostFailedAt
): WslMoveHostReadiness {
  if (reason === 'distro_stopped') {
    return 'not-running'
  }
  if (reason === 'wsl_not_ready') {
    return 'unverifiable'
  }
  const failed = {
    failed: reason,
    ...(step ? { step } : {}),
    ...(hang ? { hang } : {}),
    ...(wslError ? { wslError } : {}),
    ...(sharedServer ? { sharedServer } : {})
  }
  return setupError === undefined || NOT_TRIED_AGAIN.has(reason)
    ? failed
    : { ...failed, setupError }
}
