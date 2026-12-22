import { BACKEND_WSL_DISTRO_RUNNING_NOTIFY_CHANNEL } from '../../shared/backend/backend-control-lane'
import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  FILE_WATCH_CHANNELS,
  FILESYSTEM_WATCHER_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import type { BackendRuntimeCoreIpcHostParams } from '../../shared/backend/backend-runtime-contract'
import type { AgentStatusNotifyListener } from '../ipc/agent-hooks/agent-pane-authority-ipc'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemGitHandlersOn } from '../ipc/filesystem/source-control/filesystem-git-ipc-registration'
import { disposeWatcherProcessAndWait } from '../ipc/filesystem/watcher-process/parcel-watcher-process'
import { desktopWorktreeWatcherRemoval } from '../ipc/filesystem/watchers/filesystem-watcher'
import {
  clearFilesystemChannels,
  registerFilesystemWatcherHandlersOn,
  type FilesystemIpcRegistrar
} from '../ipc/filesystem/watchers/filesystem-watcher-ipc-registration'
import { closeAllWatchers } from '../ipc/filesystem/watchers/filesystem-watcher-shutdown'
import { setWslRendererReaskDelegate } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { setWorktreeWatcherRemoval } from '../workspaces/removal/worktree-watcher-removal'
import {
  noteWslDistroWoken,
  onWslDistroGateNote,
  wasWslDistroLastSeenRunningSettled
} from '../wsl/discovery/wsl-background-distro-gate'
import {
  onConfirmedRunningWslDistros,
  peekConfirmedRunningWslDistros
} from '../wsl/discovery/wsl-running-distro-cache'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'

export type RegisterBackendFilesystemIpcOptions = {
  registrar: FilesystemIpcRegistrar & {
    on?: (channel: string, listener: AgentStatusNotifyListener) => void
    removeListener?: (channel: string, listener: AgentStatusNotifyListener) => void
  }
  store: Store
  runtime?: Pick<OrcaRuntimeService, 'getCommitMessageAgentEnvironmentResolvers'>
  callHost?: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}

const wslDistroKey = (distro: string): string => distro.trim().toLowerCase()

/** Registers backend-owned root/file watches and Git handlers plus main-owned WSL re-ask delegation and cleanup. */
export function registerBackendFilesystemIpcHandlers(
  options: RegisterBackendFilesystemIpcOptions
): () => Promise<void> {
  const { registrar, store, runtime, callHost } = options
  let disposed = false
  let shutdown: Promise<void> | undefined
  // Distros known running (or already reported woken) so unchanged acts send nothing and no echoes loop.
  const knownRunningDistros = new Set<string>()
  const stoppedOrRefusedDistros = new Set<string>()
  let applyingMainRunningNote = false

  const reportDistroWokenToMain = (distro: string, key: string): void => {
    knownRunningDistros.add(key)
    stoppedOrRefusedDistros.delete(key)
    if (!disposed && callHost) {
      void callHost({ op: 'wslDistroWoken', distro }).catch(() => {
        knownRunningDistros.delete(key)
      })
    }
  }

  // Main owns the single WSL re-ask wait list so restarts never drop it and focus/visibility match default mode.
  setWslRendererReaskDelegate((distro, key) => {
    const normalized = wslDistroKey(distro)
    if (normalized) {
      knownRunningDistros.delete(normalized)
      stoppedOrRefusedDistros.add(normalized)
    }
    if (!disposed && callHost) {
      return callHost({ op: 'wslDistroReask', distro, key }).then(() => {})
    }
    return undefined
  })

  const onMainWslDistroRunning: AgentStatusNotifyListener = (_event, distro) => {
    if (disposed || typeof distro !== 'string') {
      return
    }
    const key = wslDistroKey(distro)
    if (!key) {
      return
    }
    knownRunningDistros.add(key)
    stoppedOrRefusedDistros.delete(key)
    applyingMainRunningNote = true
    try {
      noteWslDistroWoken(distro)
    } finally {
      applyingMainRunningNote = false
    }
  }
  registrar.on?.(BACKEND_WSL_DISTRO_RUNNING_NOTIFY_CHANNEL, onMainWslDistroRunning)

  let unsubscribeWslGateNotes: (() => void) | undefined
  let unsubscribeConfirmedRunning: (() => void) | undefined
  if (callHost) {
    for (const distro of peekConfirmedRunningWslDistros() ?? []) {
      if (wasWslDistroLastSeenRunningSettled(distro)) {
        knownRunningDistros.add(wslDistroKey(distro))
      }
    }
    // Subscribe to gate notes before confirmed-running so stop-list recording runs first.
    unsubscribeWslGateNotes = onWslDistroGateNote((note) => {
      const key = wslDistroKey(note.distro)
      if (!key) {
        return
      }
      if (note.kind === 'stopped') {
        knownRunningDistros.delete(key)
        stoppedOrRefusedDistros.add(key)
        return
      }
      if (!applyingMainRunningNote && !knownRunningDistros.has(key)) {
        reportDistroWokenToMain(note.distro, key)
      }
    })
    unsubscribeConfirmedRunning = onConfirmedRunningWslDistros((distros) => {
      const running = new Set(distros.map(wslDistroKey))
      for (const key of knownRunningDistros) {
        if (!running.has(key)) {
          knownRunningDistros.delete(key)
        }
      }
      for (const distro of distros) {
        const key = wslDistroKey(distro)
        if (!key || !wasWslDistroLastSeenRunningSettled(distro)) {
          continue
        }
        if (stoppedOrRefusedDistros.has(key)) {
          reportDistroWokenToMain(distro, key)
        } else {
          knownRunningDistros.add(key)
        }
      }
    })
  }

  setWorktreeWatcherRemoval(desktopWorktreeWatcherRemoval)
  clearFilesystemChannels(registrar, FILESYSTEM_WATCHER_CHANNELS)
  registerFilesystemWatcherHandlersOn(registrar)
  clearFilesystemChannels(registrar, FILE_WATCH_CHANNELS)
  registerLazyBackendIpcGroup(registrar, FILE_WATCH_CHANNELS, async (ipc) => {
    const { registerFileWatchHandlers } =
      await import('../ipc/filesystem/watchers/filesystem-file-watch')
    registerFileWatchHandlers(store, ipc)
    if (disposed) {
      throw new Error('Backend filesystem IPC handlers disposed while loading file watch')
    }
  })

  const context = createFilesystemHandlerContext(
    store,
    runtime?.getCommitMessageAgentEnvironmentResolvers?.(),
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations()
  )
  registerFilesystemGitHandlersOn(context, registrar, (channels, load) =>
    registerLazyBackendIpcGroup(registrar, channels, async (ipc) => {
      await load(ipc)
      if (disposed) {
        throw new Error('Backend filesystem IPC handlers disposed while loading git handlers')
      }
    })
  )

  return () => {
    if (shutdown) {
      return shutdown
    }
    disposed = true
    setWslRendererReaskDelegate(null)
    registrar.removeListener?.(BACKEND_WSL_DISTRO_RUNNING_NOTIFY_CHANNEL, onMainWslDistroRunning)
    unsubscribeWslGateNotes?.()
    unsubscribeConfirmedRunning?.()
    knownRunningDistros.clear()
    stoppedOrRefusedDistros.clear()
    clearFilesystemChannels(registrar, BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)
    setWorktreeWatcherRemoval(null)
    // Terminate the shared watcher helper alongside root/file teardown so a stuck helper
    // cannot wait 60s on individual unsubscribes and miss the backend's 15s stop deadline.
    shutdown = (async () => {
      const stopHelper = disposeWatcherProcessAndWait()
      const [helperResult] = await Promise.allSettled([stopHelper, closeAllWatchers()])
      if (helperResult.status === 'rejected') {
        throw helperResult.reason
      }
    })()
    return shutdown
  }
}
