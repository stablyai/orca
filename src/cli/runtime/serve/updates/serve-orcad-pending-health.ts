import { join } from 'node:path'
import { safeRealpath } from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import { withOrcadInstallLock } from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-lock'
import {
  readOrcadUpdateState,
  rollbackOrcadPendingUpdate,
  writeOrcadUpdateState,
  type OrcadPendingHealthUpdateState
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-update-state'

export type PendingHealthCoordinatorDeps = {
  installRoot: string
  runningRelease: () => Promise<string>
  pid: number
  checkAlive: (pid: number) => boolean
  log: (line: string) => void
}

/** Roll back a matching pending-health update under the install lock. */
export async function rollbackTargetIfPendingLocked(
  deps: PendingHealthCoordinatorDeps,
  targetPath: string,
  reason: string
): Promise<boolean> {
  return withOrcadInstallLock(
    deps.installRoot,
    async () => {
      const state = await readOrcadUpdateState(deps.installRoot)
      if (state?.phase !== 'pending-health') {
        return false
      }
      const stateTarget = await safeRealpath(
        join(deps.installRoot, ...state.targetRelease.split('/'))
      )
      if (stateTarget !== targetPath) {
        return false
      }
      deps.log(`[serve] ${reason}; rolling back to ${state.fromVersion}.`)
      await rollbackOrcadPendingUpdate(deps.installRoot, state, reason)
      return true
    },
    { pid: deps.pid, checkAlive: deps.checkAlive }
  )
}

export async function rollbackAfterHealthFailureLocked(
  deps: PendingHealthCoordinatorDeps,
  state: OrcadPendingHealthUpdateState,
  reason: string
): Promise<void> {
  await withOrcadInstallLock(
    deps.installRoot,
    async () => {
      const latest = await readOrcadUpdateState(deps.installRoot)
      if (latest?.phase !== 'pending-health' || latest.targetVersion !== state.targetVersion) {
        return
      }
      deps.log(
        `[serve] Orca ${state.targetVersion} failed post-update health check (${reason}); rolling back to ${state.fromVersion}.`
      )
      await rollbackOrcadPendingUpdate(deps.installRoot, latest, reason)
    },
    { pid: deps.pid, checkAlive: deps.checkAlive }
  )
}

export async function rollbackPendingHealthIfActiveLocked(
  deps: PendingHealthCoordinatorDeps,
  reason: string
): Promise<boolean> {
  const runningRelease = await deps.runningRelease()
  return rollbackTargetIfPendingLocked(
    deps,
    runningRelease,
    `post-update health check failed (${reason})`
  )
}

/** Claim a PID-owned pending-health startup attempt, defer if another live supervisor owns it, or roll back after a crash. */
export async function claimPendingHealthAttemptLocked(
  deps: PendingHealthCoordinatorDeps
): Promise<
  | { kind: 'none' }
  | { kind: 'rolled-back' }
  | { kind: 'claimed'; state: OrcadPendingHealthUpdateState }
> {
  const runningRelease = await deps.runningRelease()
  return withOrcadInstallLock(
    deps.installRoot,
    async () => {
      const state = await readOrcadUpdateState(deps.installRoot)
      if (state?.phase !== 'pending-health') {
        return { kind: 'none' }
      }
      const targetPath = await safeRealpath(
        join(deps.installRoot, ...state.targetRelease.split('/'))
      )
      if (targetPath !== runningRelease) {
        return { kind: 'none' }
      }
      if (state.attempts >= 1) {
        // Another live profile supervisor is currently health-checking this pending release; do not roll it back.
        if (
          typeof state.attemptPid === 'number' &&
          state.attemptPid !== deps.pid &&
          deps.checkAlive(state.attemptPid)
        ) {
          return { kind: 'none' }
        }
        const reason = 'Updated server exited before completing its startup health check.'
        deps.log(
          `[serve] Orca ${state.targetVersion} failed post-update health check (${reason}); rolling back to ${state.fromVersion}.`
        )
        await rollbackOrcadPendingUpdate(deps.installRoot, state, reason)
        return { kind: 'rolled-back' }
      }
      const nextState: OrcadPendingHealthUpdateState = {
        ...state,
        attempts: state.attempts + 1,
        attemptPid: deps.pid
      }
      await writeOrcadUpdateState(deps.installRoot, nextState)
      return { kind: 'claimed', state: nextState }
    },
    { pid: deps.pid, checkAlive: deps.checkAlive }
  )
}

export async function releasePendingHealthAttemptLocked(
  deps: PendingHealthCoordinatorDeps,
  state: OrcadPendingHealthUpdateState
): Promise<void> {
  await withOrcadInstallLock(
    deps.installRoot,
    async () => {
      const latest = await readOrcadUpdateState(deps.installRoot)
      if (
        latest?.phase !== 'pending-health' ||
        latest.targetVersion !== state.targetVersion ||
        latest.attempts <= 0 ||
        (typeof latest.attemptPid === 'number' && latest.attemptPid !== deps.pid)
      ) {
        return
      }
      await writeOrcadUpdateState(deps.installRoot, {
        ...latest,
        attempts: latest.attempts - 1,
        attemptPid: null
      })
    },
    { pid: deps.pid, checkAlive: deps.checkAlive }
  )
}
