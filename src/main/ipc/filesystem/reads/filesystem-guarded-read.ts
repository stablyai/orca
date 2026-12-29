import { resolve } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  deferRootsRefresh,
  type DeferredRootsRefresh
} from '../../../filesystem/access/allowed-roots-cache'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { FanoutEventSource } from '../../../runtime/events/event-listener-fanout'
import { abortWhenRendererGone } from '../../renderer-requests/renderer-lifetime-abort'
import { PendingRootsRefresh } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { wslDistroStopSeenAt } from '../../../wsl/discovery/wsl-distro-stop-window'
import { isWslUserActFor, runAsWslUserAct } from '../../../wsl/discovery/wsl-user-act-scope'
import {
  sameWslMappedDriveShare,
  wslMappedDrivePendingConfirmation,
  type WslDriveWake
} from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import {
  isWslMappedDriveHeld,
  wslMappedDriveLetterForCheck,
  wslMappedDriveLastKnownWslShare
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  assertWslBridgePathOnline,
  assertWslUncPathRunning,
  guardWslUncPathAccess,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { wslUncDriveFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  hasWslReadProof,
  withWslReadPermit,
  wslFileDistro,
  wslReadAdmission
} from '../../../wsl/filesystem/wsl-unc-read-limit'

const recheck = Symbol('recheck')

function canReadDistro(distro: string, since: number): boolean {
  if (isWslUserActFor(distro)) {
    return true
  }
  // A pane exit invalidates the proof, but only a confirmed stop cancels the queued read.
  if (wslDistroStopSeenAt(distro) >= since) {
    throw new WslDistroStoppedError(distro, { retryStartsIt: false })
  }
  return hasWslReadProof(distro)
}

type ResolveRead = (refresh?: DeferredRootsRefresh) => Promise<string>

// Refreshing a mounted drive can start a second distro. Wait for the workspace before touching it.
async function waitForMountRoots(
  authorize: ResolveRead,
  store: RuntimeStore,
  original: string,
  mounted: string,
  signal: AbortSignal
): Promise<void> {
  const roots = deferRootsRefresh(store, JSON.stringify([original]), () => {
    // Resolve the actual file only after checking the current drive mapping.
    throw recheck
  })
  for (;;) {
    signal.throwIfAborted()
    // Comparing differently normalized root names may itself need a stat.
    const wait = wslReadAdmission(mounted, signal)
    try {
      const check = withWslReadPermit(
        mounted,
        wait.signal,
        () => authorize(roots),
        'lookup',
        wait.advance
      )
      await waitForPromiseWithSignal(check, wait.signal).finally(wait.clear)
      return
    } catch (error) {
      if (error === recheck) {
        return
      }
      if (!(error instanceof PendingRootsRefresh)) {
        throw error
      }
      await waitForPromiseWithSignal(error.refresh, signal)
    }
  }
}

export async function guardWslFileRead<T>(
  path: string,
  authorize: ResolveRead,
  read: (filePath: string) => Promise<T>,
  options: { wake: boolean; sender: FanoutEventSource; store: RuntimeStore }
): Promise<T> {
  const original = wslFileDistro(path)
  // Drive mounts open through Windows. Gate that drive and the original distro together.
  const mount = original ? wslUncDriveFsPath(resolve(path)) : null
  const source = mount ?? path
  const mountDistro = mount ? original : null
  if (mount) {
    assertWslBridgePathOnline(path)
  }
  let admitted = false
  let lifetime = original ? abortWhenRendererGone(options.sender) : undefined
  const mounted = mount && wslFileDistro(mount)
  const gatedDistro = mounted ?? original
  let wait: ReturnType<typeof wslReadAdmission> | undefined
  try {
    if (lifetime && gatedDistro && options.wake) {
      if (mounted && original) {
        // Start can list the original distro's worktrees without waking the drive's distro.
        const { signal } = lifetime
        await runAsWslUserAct(
          original,
          () => waitForMountRoots(authorize, options.store, original, mounted, signal),
          { preflight: true }
        )
      }
      wait = wslReadAdmission(gatedDistro, lifetime.signal)
    }
    const admission: WslDriveWake | undefined = wait ?? lifetime
    return await guardWslUncPathAccess(
      source,
      async () => {
        admission?.signal.throwIfAborted()
        const distro = wslFileDistro(path)
        if (!distro) {
          admitted = true
          return read(await authorize())
        }
        lifetime ??= abortWhenRendererGone(options.sender)
        const letter = wslMappedDriveLetterForCheck(source)
        const share = () => letter && wslMappedDriveLastKnownWslShare(letter)
        const mapped = share()
        const target = mapped && wslFileDistro(source)
        const queuedAt = performance.now()
        const pendingMapping = () => letter && mapped && wslMappedDrivePendingConfirmation(letter)
        // The drive Windows just opened outranks a stale registry entry, only for this act.
        const overruled =
          admission?.confirmed && sameWslMappedDriveShare(admission.confirmed, mapped)
            ? pendingMapping()
            : null
        const canStart = () => {
          wait?.signal.throwIfAborted()
          if (
            wslFileDistro(path)?.toLowerCase() !== distro.toLowerCase() ||
            !sameWslMappedDriveShare(share(), mapped) ||
            (isWslMappedDriveHeld(source) && !isWslUserActFor(target ?? distro))
          ) {
            throw new WslDistroUnverifiableError(distro)
          }
          const pending = pendingMapping()
          return (
            (!pending || pending === overruled) &&
            canReadDistro(distro, queuedAt) &&
            (!target || target === distro || canReadDistro(target, queuedAt))
          )
        }
        const readDistro = wslFileDistro(source)
        const admissionDistro = readDistro ?? distro
        if (wait && gatedDistro !== admissionDistro) {
          wait.clear()
          wait = undefined
        }
        wait ??= wslReadAdmission(admissionDistro, lifetime.signal)
        const wake = isWslUserActFor(distro)
        let retriedAuthorization = false
        const roots = deferRootsRefresh(
          options.store,
          wake ? JSON.stringify([distro, target]) : '',
          () => {
            if (!canStart()) {
              throw recheck
            }
          }
        )
        for (;;) {
          const { signal: untilAdmitted, clear, refresh } = wait
          const pending = withWslReadPermit<T | typeof recheck>(
            readDistro,
            untilAdmitted,
            async () => {
              if (!canStart()) {
                if (retriedAuthorization) {
                  throw new WslDistroUnverifiableError(distro)
                }
                return recheck
              }
              admitted = true
              // Give background reads a fresh lease. A user's first touch can take longer to boot.
              if (wake) {
                clear()
              } else {
                refresh()
              }
              const filePath = await authorize(roots).catch((error) => {
                if (error === recheck) {
                  return null
                }
                throw error
              })
              if (filePath !== null && canStart()) {
                clear()
                return read(filePath)
              }
              // A workspace can disappear while queued. Never reuse an authorization across a wait.
              if (retriedAuthorization) {
                throw new WslDistroUnverifiableError(distro)
              }
              retriedAuthorization = true
              return recheck
            },
            wake ? 'wake' : 'background',
            wait.advance
          )
          const result = await waitForPromiseWithSignal(pending, untilAdmitted).catch((error) => {
            if (error instanceof PendingRootsRefresh) {
              return error
            }
            throw error
          })
          if (result instanceof PendingRootsRefresh) {
            // A catalog rebuild can wait on unrelated repositories. Reacquire before any file I/O.
            clear()
            await waitForPromiseWithSignal(result.refresh, lifetime.signal)
            wait = wslReadAdmission(admissionDistro, lifetime.signal)
            continue
          }
          if (result !== recheck) {
            return result
          }
          // Outside the filesystem slots, give the new probe its own deadline.
          untilAdmitted.throwIfAborted()
          refresh()
          await waitForPromiseWithSignal(
            assertWslUncPathRunning(source, mountDistro),
            untilAdmitted
          )
          if (!canStart()) {
            throw new WslDistroUnverifiableError(distro)
          }
          clear()
          wait = wslReadAdmission(admissionDistro, lifetime.signal)
        }
      },
      {
        wake: options.wake,
        wslDistro: mountDistro,
        admission,
        didStart: options.wake ? () => admitted : undefined
      }
    )
  } finally {
    wait?.clear()
    lifetime?.dispose()
  }
}
