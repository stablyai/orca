import {
  getRuntimeFileWatcherLeases,
  registerRuntimeFileWatcherRelease
} from './file-watcher-leases'
import {
  guardRuntimeRead,
  requireLocalRuntimeFileRoute,
  requireRuntimeReadFileProvider,
  runtimeFileSshTargetId,
  resolveFileExplorerPath
} from '../file-target'
import type { RuntimeFileCommandHost } from '../file-command-host'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  isUnavailablePathError,
  watchForPathAvailability
} from '../../../filesystem/path-availability-watch'
import { isPathOutsideAllowedDirectoriesError } from '#shared/file-access/local-file-access'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { FsChangeEvent } from '#shared/file-watch/filesystem-change-event'
import { sortDirEntries } from '#shared/file-listing/file-name-sort'
import { resolveAuthorizedPath } from '../../../filesystem/access/filesystem-auth'
import { resolveRuntimeAuthorizedPath } from '../chat-scratch-file-root'
import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { WindowsRuntimeWatchPool } from './windows-runtime-watch-pool'
import { waitForDistroShare, waitForStoppedDistro } from './stopped-distro-watch-wait'
import { beginWatcherInstall } from '../../../workspaces/removal/watcher-removal-gate'
import {
  closeFileExplorerWatcherInWatcherProcess,
  watchFileExplorerInWatcherProcess
} from './file-watcher-host'
import { createRootPathRewriter } from '../../../filesystem/watcher-process/watcher-event-root-path-rewrite'
import { findWslHostWindowsDrivePath } from '../../terminal/launch/wsl-host-windows-drive-guard'

type RuntimeFileWatchHost = Pick<
  RuntimeFileCommandHost,
  'getRuntimeId' | 'requireStore' | 'resolveRuntimeFileTarget'
>

export class RuntimeFileWatches {
  private readonly windowsWatches = new WindowsRuntimeWatchPool()

  constructor(private readonly host: RuntimeFileWatchHost) {}

  async readFileExplorerDir(
    worktreeSelector: string,
    relativePath: string,
    options: { followSymlinks?: boolean; allowProjectFolderLinks?: boolean } = {}
  ): Promise<DirEntry[]> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    // Providers do not guarantee directory ordering.
    return sortDirEntries(
      await requireRuntimeReadFileProvider(target, this.host, {
        allowProjectFolderLinks: options.allowProjectFolderLinks
      }).readDir(target.path, { followSymlinks: options.followSymlinks })
    )
  }

  async watchFileExplorer(
    worktreeSelector: string,
    callback: (events: FsChangeEvent[]) => void,
    onTerminalError: (error: Error) => void = () => undefined,
    signal?: AbortSignal
  ): Promise<() => Promise<void>> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, '')
    // Reject runtime-host namespace mismatches before registering watcher leases.
    const sshTargetId = runtimeFileSshTargetId(target)
    const open = async (): Promise<{
      unsubscribe: () => Promise<void>
      rootPaths: string[]
    }> => {
      const finishInstall = beginWatcherInstall(target.path, sshTargetId)
      try {
        requireLocalRuntimeFileRoute(target)
        const rootPath = await guardRuntimeRead(target.path, () =>
          resolveRuntimeAuthorizedPath(target.path, this.host.requireStore())
        )
        const rootStats = await stat(rootPath)
        if (!rootStats.isDirectory()) {
          throw new Error('not_a_directory')
        }
        // A WSL host's drvfs root: inotify misses edits made from Windows, and the delivery canary
        // (it probes tmpdir) would still read healthy. Clients refresh this tree on window focus.
        if (await findWslHostWindowsDrivePath(rootPath)) {
          return { unsubscribe: async () => undefined, rootPaths: [target.path, rootPath] }
        }
        // Clients drop events outside the workspace's own spelling of its path.
        const toTargetPath = createRootPathRewriter(target.path, rootPath)
        const onEvents =
          rootPath === target.path
            ? callback
            : (events: FsChangeEvent[]): void =>
                callback(
                  events.map((event) => ({
                    ...event,
                    absolutePath: toTargetPath(event.absolutePath)
                  }))
                )
        if (process.platform === 'win32') {
          const close = await this.windowsWatches.watch(rootPath, onEvents, onTerminalError, signal)
          return { unsubscribe: close, rootPaths: [target.path, rootPath] }
        }
        // #5308/#8212: isolate native faults and blocking crawls from main/serve.
        const dispose = await watchFileExplorerInWatcherProcess(
          rootPath,
          onEvents,
          onTerminalError,
          signal
        )
        return { unsubscribe: dispose, rootPaths: [target.path, rootPath] }
      } finally {
        finishInstall()
      }
    }
    let recovering = false
    let shareAttempts: number | undefined
    const openInitial = async (): ReturnType<typeof open> => {
      for (;;) {
        signal?.throwIfAborted()
        try {
          return await open()
        } catch (error) {
          if (
            error instanceof WslDistroStoppedError ||
            error instanceof WslDistroUnverifiableError
          ) {
            recovering = true
            await waitForStoppedDistro(error.distro, signal)
            shareAttempts = 0
            continue
          }
          // Polling this path could start the distro again, so its tries are few.
          if (shareAttempts !== undefined) {
            if (
              isUnavailablePathError(error) &&
              (await waitForDistroShare(shareAttempts++, signal))
            ) {
              continue
            }
            throw error
          }
          if (sshTargetId || isWslUncPath(target.path) || !isUnavailablePathError(error)) {
            throw error
          }
        }
        recovering = true
        let stopWaiting: (() => void) | undefined
        try {
          await waitForPromiseWithSignal(
            new Promise<void>((ready) => {
              stopWaiting = watchForPathAvailability(target.path, ready, (s) => s.isDirectory())
            }),
            signal
          )
        } finally {
          stopWaiting?.()
        }
      }
    }
    const initial = await openInitial()
    if (recovering) {
      callback([{ kind: 'overflow', absolutePath: target.path, resync: true }])
    }
    return registerRuntimeFileWatcherRelease(
      this.host.getRuntimeId(),
      sshTargetId,
      initial.rootPaths,
      initial.unsubscribe,
      async () => {
        const { unsubscribe } = await open()
        // Changes made while the watcher was closed for removal were never reported.
        if (!signal?.aborted) {
          callback([{ kind: 'overflow', absolutePath: target.path, resync: true }])
        }
        return unsubscribe
      },
      onTerminalError
    )
  }

  async closeFileExplorerWatchersForPath(rootPath: string, connectionId?: string): Promise<void> {
    const leases = getRuntimeFileWatcherLeases(this.host.getRuntimeId(), connectionId, rootPath)
    if (leases) {
      await Promise.all(Array.from(leases, (lease) => lease.suspend()))
    }
    // Windows watches in-process, so only the leases above exist; Git may already have revoked the path.
    if (!connectionId && process.platform !== 'win32') {
      // Failed setup may still own a child without having published a lease-release callback.
      // Closing only looks up existing watches, so a revoked path still closes.
      const resolvedRootPath = await resolveAuthorizedPath(
        rootPath,
        this.host.requireStore()
      ).catch((error: unknown) => {
        if (!isPathOutsideAllowedDirectoriesError(error)) {
          throw error
        }
        return resolve(rootPath)
      })
      await closeFileExplorerWatcherInWatcherProcess(resolvedRootPath)
    }
  }

  async restoreFileExplorerWatchersAfterFailedRemoval(
    rootPath: string,
    connectionId?: string
  ): Promise<void> {
    const leases = getRuntimeFileWatcherLeases(this.host.getRuntimeId(), connectionId, rootPath)
    if (leases) {
      await Promise.all(Array.from(leases, (lease) => lease.resume()))
    }
  }

  forgetFileExplorerWatchersAfterRemoval(rootPath: string, connectionId?: string): void {
    const leases = getRuntimeFileWatcherLeases(this.host.getRuntimeId(), connectionId, rootPath)
    if (leases) {
      for (const lease of Array.from(leases)) {
        lease.forget()
      }
    }
  }
}
