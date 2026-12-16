import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { app, ipcMain, shell } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { spawnDetachedWithoutInheritance } from '@orca/process-host/isolated-detached-spawn'
import {
  ORCA_UNINSTALL_STEPS,
  type OrcaUninstallCommitPlanResult,
  type OrcaUninstallFinishAction,
  type OrcaUninstallPlan,
  type OrcaUninstallRunStepArgs
} from '../../shared/uninstall/orca-uninstall-types'
import {
  getOrcaUninstallStepStates,
  markOrcaUninstallStepFailed
} from '../../shared/uninstall/orca-uninstall-steps'
import { translateMain } from '../i18n/main-i18n'
import { getClaudeAgentViewService } from '../claude/agent-view/agent-view-service'
import type { Store } from '../persistence/loading-store/store'
import { getLinuxRootPackageType } from '../updater/linux-package/linux-update-package-type'
import {
  findWindowsUninstaller,
  resolveOrcaInstallIdentity
} from '../uninstall/orca-install-identity'
import {
  buildOrcaUninstallPlan,
  runOrcaUninstallStep,
  type OrcaUninstallHost
} from '../uninstall/orca-uninstall-cleanup'
import { hasChangedUninstallDestructiveTargets } from '../uninstall/orca-uninstall-plan-diff'
import {
  listOrcaUninstallSshHosts,
  removeOrcaUninstallSshHostHooks
} from '../uninstall/orca-uninstall-ssh-hosts'
import {
  reconcileUninstallDaemonExits,
  stopTerminalDaemonsForUninstall
} from '../daemon/providers/lifecycle/daemon-uninstall-shutdown'
import {
  cancelDeferredDaemonProviderInit,
  waitForDrainingDaemonInits
} from '../daemon/providers/lifecycle/daemon-provider-state'
import { acquireDeferredAdmissionFence } from '../daemon/providers/lifecycle/daemon-provider-lazy-fences'
import { cancelAndDrainPendingLocalPtySpawns } from '../providers/local-pty/local-pty-spawn-state'
import {
  acquireHostUninstallValidationFence,
  drainHostLaunches,
  markHostUninstallFenced
} from '../startup/quit/host-shutdown-state'
import {
  isLocalTerminalDaemonLive,
  listLocalTerminalDaemonTargets
} from '../daemon/launch/local-terminal-daemon-stop'
import { readLocalCliInstallStatus, removeLocalCliRegistration } from './cli'

async function createHost(store: Store): Promise<OrcaUninstallHost> {
  const userDataPath = app.getPath('userData')
  return {
    platform: process.platform,
    homeDir: homedir(),
    userDataPath,
    uid: process.getuid?.() ?? 0,
    identity: await resolveOrcaInstallIdentity({
      platform: process.platform,
      isPackaged: app.isPackaged,
      exePath: app.getPath('exe'),
      homeDir: homedir(),
      env: process.env,
      linuxPackageType: process.platform === 'linux' ? getLinuxRootPackageType() : null
    }),
    disableAgentStatusHooks: async () => {
      await store.updateSettingsAndFlush(
        { agentStatusHooksEnabled: false },
        { notifyListeners: true }
      )
      // Settle the agent-view disable so it can't rewrite the marker after cleanup deletes it.
      await getClaudeAgentViewService().reconcile(store.getSettings())
    },
    launchSettings: store.getSettings(),
    getCliStatus: readLocalCliInstallStatus,
    removeCli: removeLocalCliRegistration,
    listHosts: () => listOrcaUninstallSshHosts(userDataPath),
    removeHostHooks: (hostId) => removeOrcaUninstallSshHostHooks(userDataPath, hostId),
    listTerminalDaemonTargets: () => listLocalTerminalDaemonTargets(userDataPath),
    stopTerminalDaemon: (targets) => stopTerminalDaemonsForUninstall(userDataPath, targets)
  }
}

async function openWindowsUninstaller(appPath: string | null): Promise<void> {
  const uninstaller =
    process.platform === 'win32' && appPath ? await findWindowsUninstaller(appPath) : null
  if (!appPath || !uninstaller) {
    throw new Error('The Orca uninstaller was not found.')
  }
  const child = spawnDetachedWithoutInheritance({ program: uninstaller, args: [], cwd: appPath })
  child.unref()
  // Quit only once it starts; a refused launch rejects to Settings' error toast.
  await once(child, 'spawn')
}

export function registerOrcaUninstallHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const previews = new Map<string, OrcaUninstallPlan>()
  const queue = new Map<string, Promise<void>>()
  const serialize = <T>(operation: () => Promise<T>) =>
    runKeyedSerializedOperation(queue, 'uninstall', operation)
  let committed: OrcaUninstallPlan | null = null
  const rememberPlan = (plan: OrcaUninstallPlan): OrcaUninstallPlan => {
    const planId = randomUUID()
    previews.set(planId, plan)
    const oldest = previews.keys().next().value
    if (previews.size > 16 && oldest) {
      previews.delete(oldest)
    }
    return { ...plan, planId }
  }
  const requireCommitted = (planId: string): OrcaUninstallPlan => {
    if (!committed || !planId || committed.planId !== planId) {
      throw new Error('Uninstall plan expired. Refresh and confirm again.')
    }
    return committed
  }
  const buildPlan = async () => {
    const host = await createHost(store)
    return { host, plan: await buildOrcaUninstallPlan(host) }
  }
  const preview = async () => rememberPlan((await buildPlan()).plan)

  ipc.handle('orcaUninstall:getPlan', () =>
    serialize(async () => (committed ? { ...committed, completed: true } : await preview()))
  )

  ipc.handle('orcaUninstall:commitPlan', (event, planId: string) =>
    serialize(async (): Promise<OrcaUninstallCommitPlanResult> => {
      const approved = previews.get(planId)
      if (!approved) {
        throw new Error('Uninstall plan expired. Refresh and confirm again.')
      }
      const releaseHostFence = acquireHostUninstallValidationFence()
      const releaseDeferredFence = acquireDeferredAdmissionFence()
      try {
        await Promise.all([cancelAndDrainPendingLocalPtySpawns(), drainHostLaunches()])
        if (!(await waitForDrainingDaemonInits())) {
          throw new Error('Terminal startup is still stopping. Try again in a moment.')
        }
        const { host, plan: latest } = await buildPlan()
        if (hasChangedUninstallDestructiveTargets(approved, latest)) {
          previews.delete(planId)
          return { status: 'reconfirm', plan: rememberPlan(latest) }
        }
        // Only the confirmed terminal step can stop a daemon, including an abandoned startup.
        markHostUninstallFenced()
        await cancelDeferredDaemonProviderInit('disconnect')
        previews.clear()
        let plan: OrcaUninstallPlan = { ...approved, planId }
        for (const step of ORCA_UNINSTALL_STEPS) {
          if (!getOrcaUninstallStepStates(plan, step).length) {
            continue
          }
          try {
            event.senderFrame?.send('orcaUninstall:progress', plan, step)
          } catch {
            // The originating window can close while cleanup continues.
          }
          try {
            plan = await runOrcaUninstallStep(plan, step, host)
          } catch (error) {
            console.error(`[uninstall] step ${step} failed:`, error)
            plan = markOrcaUninstallStepFailed(
              plan,
              { step },
              translateMain('settings.uninstall.stepFailed', 'Orca could not finish this step.')
            )
          }
        }
        committed = plan
        return { status: 'committed', plan }
      } finally {
        releaseDeferredFence()
        releaseHostFence()
      }
    })
  )

  ipc.handle(
    'orcaUninstall:runStep',
    (_event, args: OrcaUninstallRunStepArgs & { planId: string }) =>
      serialize(async () => {
        if (!ORCA_UNINSTALL_STEPS.includes(args?.step)) {
          throw new Error(`Unknown uninstall step: ${String(args?.step)}`)
        }
        const plan = requireCommitted(args.planId)
        const only = Array.isArray(args.only)
          ? args.only.filter((id): id is string => typeof id === 'string')
          : undefined
        committed = await runOrcaUninstallStep(plan, args.step, await createHost(store), only)
        return committed
      })
  )

  ipc.handle('orcaUninstall:finish', (_event, action: OrcaUninstallFinishAction, planId: string) =>
    serialize(async (): Promise<OrcaUninstallPlan | null> => {
      const plan = requireCommitted(planId)
      if (action === 'reveal-app') {
        if (plan.appPath) {
          shell.showItemInFolder(plan.appPath)
        }
        return null
      }
      if (action === 'open-windows-uninstaller' || action === 'quit') {
        const userDataPath = app.getPath('userData')
        const next = (await isLocalTerminalDaemonLive(userDataPath))
          ? (await buildPlan()).plan
          : null
        if (plan.terminalDaemon && plan.terminalDaemon.state !== 'removed') {
          reconcileUninstallDaemonExits(
            plan.terminalDaemon.targets,
            next?.terminalDaemon?.targets ?? []
          )
        }
        if (next) {
          committed = null
          return rememberPlan(next)
        }
        if (action === 'open-windows-uninstaller') {
          await openWindowsUninstaller(plan.appPath)
        }
        app.quit()
      }
      return null
    })
  )
}
