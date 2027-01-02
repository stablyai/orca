import { SPEECH_REPLAY_CHANNELS, SPEECH_IPC_CHANNELS } from '#shared/backend/backend-document-ipc'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { ensureSpeechServiceFactories } from '../speech/speech-runtime-service'
import { lstat, readdir } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  bunAotRuntimeBundledPath,
  bunAotRuntimeInstallPath
} from '../bun-runtime/bun-aot-runtime-download'
import { daemonJitInstallPath } from '../bun-runtime/daemon-jit-download'
import { findReadyDaemonJitRuntime } from '../bun-runtime/daemon-jit-store'
import {
  bunAotGlobals,
  bunAotRuntimeProvenReady,
  getInstalledBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import {
  registerBunAotRuntimeHandlers,
  prepareBunAotRuntimeForBoot,
  startBunAotRuntimeLifecycle
} from '../ipc/bun-aot-runtime'
import { scheduleBunAotPolicyLiveUpdates } from '../bun-runtime/bun-aot-runtime-early-safety'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { FloatingTerminalCwdRequest } from '#shared/ui-chrome/ui-chrome-types'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyIpcGroup } from '../ipc/lazy-ipc-group'

export function registerFloatingWorkspaceReads(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle('app:getFloatingTerminalCwd', async (_event, args?: FloatingTerminalCwdRequest) => {
    const { resolveFloatingTerminalCwd } =
      await import('../workspaces/paths/floating-workspace-directory')
    return resolveFloatingTerminalCwd(store, args)
  })

  ipc.handle('app:getFloatingMarkdownDirectory', async () => {
    const { ensureDefaultFloatingWorkspacePath } =
      await import('../workspaces/paths/floating-workspace-directory')
    return ensureDefaultFloatingWorkspacePath()
  })
}

export function registerBackendSpeech({
  registrar,
  store,
  runtime,
  callHost
}: {
  registrar: IpcHandleRegistrar
  store: Store
  runtime: OrcaRuntimeService
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}): void {
  registerLazyIpcGroup(
    registrar,
    [...SPEECH_IPC_CHANNELS, ...SPEECH_REPLAY_CHANNELS],
    async (ipc) => {
      const [, { registerSpeechHandlers }] = await Promise.all([
        ensureSpeechServiceFactories(),
        import('../ipc/speech')
      ])
      registerSpeechHandlers(
        store,
        runtime.parts.host.accounts.getCommitMessageAgentEnvironment(),
        ipc,
        () => callHost({ op: 'speechMicrophone' })
      )
    }
  )
}

export function registerBackendDesktopGroups({
  registrar,
  store,
  runtime
}: {
  registrar: IpcHandleRegistrar & { removeHandler?(channel: string): void }
  store: Store
  runtime: OrcaRuntimeService
}): () => void {
  registerFloatingWorkspaceReads(store, registrar)
  registerBunAotRuntimeHandlers(store, registrar, broadcastToAllWindows)
  registerLazyIpcGroup(registrar, ['memory:getSnapshot'], async (ipc) => {
    const { collectMemorySnapshot } = await import('../memory/collector')
    ipc.handle('memory:getSnapshot', () => collectMemorySnapshot(store))
  })
  registerLazyIpcGroup(registrar, ['memory:readPerfNoticeSignals'], async (ipc) => {
    const { readPerfNoticeSignals } = await import('../perf-notices/perf-notice-signals')
    ipc.handle('memory:readPerfNoticeSignals', () => readPerfNoticeSignals(store))
  })
  registerLazyIpcGroup(registrar, ['slackHandOff:redeem'], async (ipc) => {
    const { registerSlackHandOffHandlers } = await import('../ipc/slack-hand-off')
    registerSlackHandOffHandlers(() => runtime.parts.bots.getConnectorCloud(), ipc)
  })
  registerLazyIpcGroup(registrar, ['localhostWorktreeLabels:register'], async (ipc) => {
    const { registerLocalhostWorktreeLabelHandlers } =
      await import('../ipc/ports/localhost-worktree-labels')
    registerLocalhostWorktreeLabelHandlers(store, ipc)
  })
  return () => {
    registrar.removeHandler?.('memory:getSnapshot')
    registrar.removeHandler?.('memory:readPerfNoticeSignals')
    registrar.removeHandler?.('app:getFloatingTerminalCwd')
    registrar.removeHandler?.('app:getFloatingMarkdownDirectory')
    registrar.removeHandler?.('slackHandOff:redeem')
    registrar.removeHandler?.('localhostWorktreeLabels:register')
  }
}

// Presence alone gates launch. The normal boot checks decide whether the file can run.
async function hasDaemonRuntimeCandidate(): Promise<boolean> {
  const app = getAppEnvironment()
  const userData = app.getPath('userData')
  const version = app.getVersion()
  const installed = bunAotRuntimeInstallPath(userData, version)
  const staged = daemonJitInstallPath(userData, version)
  const present = await readdir(dirname(installed)).then(
    (names) => names.includes(basename(installed)) || names.includes(basename(staged)),
    (error: unknown) => !isFileMissing(error)
  )
  if (present) {
    return true
  }
  if (!app.isPackaged()) {
    return false
  }
  const bundled = bunAotRuntimeBundledPath(process.resourcesPath)
  if (
    bundled &&
    (await lstat(bundled).then(
      () => true,
      (error: unknown) => !isFileMissing(error)
    ))
  ) {
    return true
  }
  // macOS publishes the signed daemon as an app bundle outside the downloads folder.
  return (
    process.platform === 'darwin' && Boolean(await findReadyDaemonJitRuntime(userData, version))
  )
}

type PublishBunRuntime = (path: string | null, held: boolean, proven: boolean) => void

export function createBackendBunRuntime(publish: PublishBunRuntime) {
  const ready = Promise.withResolvers<void>()
  void ready.promise.catch(() => {})
  let gate: Promise<void> | undefined
  return {
    macosLoginSessionWatch: process.platform === 'darwin' && process.type === 'utility',
    beforeDaemonSpawn() {
      gate ??= hasDaemonRuntimeCandidate().then((present) => (present ? ready.promise : undefined))
      return gate
    },
    async prepare(store: Store) {
      ready.resolve(prepareBackendBunRuntime(store, publish))
      await ready.promise
      gate = ready.promise
    },
    cancel: () => ready.reject(new Error('Backend startup stopped'))
  }
}

function observeInstalledBunAotRuntime(publish: PublishBunRuntime): () => void {
  const changed = (): void =>
    publish(
      getInstalledBunAotRuntimePath(),
      bunAotGlobals.__orcaBunAotHelpersHeld === true,
      bunAotRuntimeProvenReady()
    )
  bunAotGlobals.__orcaBunAotRuntimeChanged = changed
  changed()
  return () => {
    delete bunAotGlobals.__orcaBunAotRuntimeChanged
  }
}

async function prepareBackendBunRuntime(store: Store, publish: PublishBunRuntime): Promise<void> {
  const app = getAppEnvironment()
  scheduleBunAotPolicyLiveUpdates({
    store,
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged(),
    onWillQuit: (cleanup) => app.onWillQuit(cleanup)
  })
  await prepareBunAotRuntimeForBoot(store)
  app.onWillQuit(observeInstalledBunAotRuntime(publish))
  await startBunAotRuntimeLifecycle(store)
}
