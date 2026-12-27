/**
 * Readies a distro's WSL host for an automatic move step, never booting the distro:
 * only a distro the running-distro read confirms gets its host connected, or added for a bridge
 * user who never added one. A failed read proves nothing, so it never counts as stopped.
 */
import {
  readSettledConfirmedRunningWslDistros,
  type WslRunningDistrosRead
} from '../../../wsl/discovery/wsl-background-distro-gate'
import {
  WslDistroNotRunningError,
  WslDistroUnverifiableConnectError,
  WslOrcadConnectionSupersededError
} from '../../../wsl/orcad/wsl-orcad-connection-errors'
import { errorMessage } from '#shared/errors/error-message'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslHostAddResult } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslMoveHostReadiness } from '../orchestration/wsl-move-orchestrator-ports'

export type WslMoveHostReadinessDeps = {
  /** Defaults to the gate's settled read, begun now: after a stop, a kept list would hide a later start. */
  readRunningDistros?: (distro: string) => Promise<WslRunningDistrosRead>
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
    return leftAlone ? 'failed' : 'not-running'
  }
  if (deps.isHostReady(distro)) {
    return 'ready'
  }
  // Re-read after the running-distro await: a Remove may have started, or finished, meanwhile.
  if ((await deps.removalPending(distro)) || !stillWanted()) {
    return 'failed'
  }
  try {
    if (await deps.hasHost(distro)) {
      if ((await deps.keptDisconnected(distro)) || !stillWanted()) {
        return 'failed'
      }
      // The list may have gone stale since: a stopped distro must fail the step, not boot.
      // An automatic step, not the user's: it respects a held lasting launch refusal.
      await deps.connect(distro, { noBoot: true, background: true })
    } else {
      if (connectOnly || !stillWanted()) {
        return 'failed'
      }
      const added = await deps.add(distro)
      if (!added.ok) {
        return stillWanted() ? addReadiness(added) : 'failed'
      }
    }
  } catch (error) {
    if (error instanceof WslDistroNotRunningError) {
      return 'not-running'
    }
    if (error instanceof WslDistroUnverifiableConnectError) {
      return 'unverifiable'
    }
    const ended =
      error instanceof WslOrcadConnectionSupersededError ||
      !stillWanted() ||
      (await deps.removalPending(distro)) ||
      (await deps.keptDisconnected(distro))
    return ended ? 'failed' : { setupFailed: errorMessage(error) }
  }
  return deps.isHostReady(distro) ? 'ready' : 'failed'
}

/** Only a set-up that was tried and failed is worth trying again; other refusals wait for a change. */
function addReadiness(added: Extract<WslHostAddResult, { ok: false }>): WslMoveHostReadiness {
  if (added.kind === 'distro-stopped') {
    return 'not-running'
  }
  if (added.errorCode === 'distroUnverifiable' || added.errorCode === 'distroListUnavailable') {
    return 'unverifiable'
  }
  const tried = added.kind === 'failed' || added.kind === 'deferred'
  return tried && !added.closed && added.errorCode !== 'notRegistered'
    ? { setupFailed: added.message }
    : 'failed'
}
