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
import { getClaudeAgentViewService } from '../claude/agent-view/agent-view-service'
import type { Store } from '../persistence/loading-store/store'
import { isHostUninstallFenced } from '../startup/quit/host-shutdown-state'
import { getLinuxRootPackageType } from '../updater/linux-package/linux-update-package-type'
import {
  findWindowsUninstaller,
  pathExistsStrict,
  resolveOrcaInstallIdentity,
  type OrcaInstallIdentity
} from '../uninstall/orca-install-identity'
import { runOrcaUninstallStep } from '../uninstall/orca-uninstall-cleanup'
import {
  commitOrcaUninstall,
  prepareUninstallQuit,
  previewUninstall,
  runConfirmedTerminalStep,
  type UninstallHost,
  type UninstallPreview,
  type UninstallResult
} from '../uninstall/orca-uninstall-execution'
import {
  listOrcaUninstallSshHosts,
  removeOrcaUninstallSshHostHooks
} from '../uninstall/orca-uninstall-ssh-hosts'
import {
  reconcileUninstallDaemonExits,
  stopTerminalDaemonsForUninstall
} from '../daemon/providers/lifecycle/daemon-uninstall-shutdown'
import {
  isLocalTerminalDaemonLive,
  isTerminalDaemonTargetListed,
  listLocalTerminalDaemonTargets
} from '../daemon/launch/local-terminal-daemon-stop'
import { readLocalCliInstallStatus, removeLocalCliRegistration } from './cli'

async function resolveCurrentIdentity(
  linuxPackageType: 'deb' | 'rpm' | null,
  exists?: (path: string) => Promise<boolean>
): Promise<OrcaInstallIdentity> {
  return resolveOrcaInstallIdentity({
    platform: process.platform,
    isPackaged: app.isPackaged,
    exePath: app.getPath('exe'),
    homeDir: homedir(),
    env: process.env,
    linuxPackageType,
    ...(exists ? { exists } : {})
  })
}

function createHost(
  store: Store,
  pendingExits: Set<string>,
  identity: OrcaInstallIdentity,
  targets: readonly string[] = []
): UninstallHost {
  const userDataPath = app.getPath('userData')
  return {
    platform: process.platform,
    homeDir: homedir(),
    userDataPath,
    uid: process.getuid?.() ?? 0,
    identity,
    // Strict re-probe at commit/step time, before any deletion; linuxPackageType never
    // affects otherOrcaBuildName, so the probe passes null instead of resolving it.
    findOtherOrcaBuild: async () =>
      (await resolveCurrentIdentity(null, pathExistsStrict)).otherOrcaBuildName,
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
    isTerminalDaemonLive: () => isLocalTerminalDaemonLive(userDataPath),
    stopTerminalDaemon: () => stopTerminalDaemonsForUninstall(userDataPath, targets, pendingExits)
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
  const previews = new Map<string, UninstallPreview>()
  const queue = new Map<string, Promise<void>>()
  const serialize = <T>(operation: () => Promise<T>) =>
    runKeyedSerializedOperation(queue, 'uninstall', operation)
  let committed: UninstallPreview | null = null
  let reconfirming: OrcaUninstallPlan | null = null
  // Track draining processes across plans, never a shutdown refused for an ownership mismatch.
  const pendingExits = new Set<string>()
  const reconcileExits = async (listed: readonly string[]): Promise<void> => {
    for (const target of pendingExits) {
      if (!isTerminalDaemonTargetListed(target, listed)) {
        await reconcileUninstallDaemonExits([target], listed)
        pendingExits.delete(target)
      }
    }
  }
  const rememberPlan = async (preview: UninstallPreview): Promise<OrcaUninstallPlan> => {
    // An inconclusive listing says nothing about pending PIDs. Finish still checks every exit.
    if (preview.plan.terminalDaemon?.state !== 'needs-user') {
      await reconcileExits(preview.targets)
    }
    const plan = { ...preview.plan, planId: randomUUID() }
    // After validation releases its temporary fence, only a started cleanup remains fenced.
    if (isHostUninstallFenced()) {
      previews.clear()
      committed = null
      reconfirming = plan
    }
    previews.set(plan.planId, { ...preview, plan })
    const oldest = previews.keys().next().value
    if (previews.size > 16 && oldest) {
      previews.delete(oldest)
    }
    return plan
  }
  const requireCommitted = (planId: string): UninstallPreview => {
    if (!committed || !planId || committed.plan.planId !== planId) {
      throw new Error('Uninstall plan expired. Refresh and confirm again.')
    }
    return committed
  }
  const recordResult = async ({
    status,
    preview
  }: UninstallResult): Promise<OrcaUninstallCommitPlanResult> => {
    if (status === 'reconfirm') {
      return { status, plan: await rememberPlan(preview) }
    }
    previews.clear()
    reconfirming = null
    committed = preview
    return { status, plan: preview.plan }
  }

  ipc.handle('orcaUninstall:getPlan', () =>
    serialize(async () => {
      if (committed) {
        return { ...committed.plan, completed: true }
      }
      if (reconfirming) {
        return reconfirming
      }
      const identity = await resolveCurrentIdentity(
        process.platform === 'linux' ? getLinuxRootPackageType() : null
      )
      return rememberPlan(await previewUninstall(createHost(store, pendingExits, identity)))
    })
  )

  ipc.handle('orcaUninstall:commitPlan', (event, planId: string) =>
    serialize(async () => {
      const approved = previews.get(planId)
      if (!approved) {
        throw new Error('Uninstall plan expired. Refresh and confirm again.')
      }
      const host = createHost(store, pendingExits, approved.plan, approved.targets)
      const result = await commitOrcaUninstall(approved, host, (plan, step) => {
        try {
          event.senderFrame?.send('orcaUninstall:progress', plan, step)
        } catch {
          // The originating window can close while cleanup continues.
        }
      })
      const recorded = await recordResult(result)
      previews.delete(planId)
      return recorded
    })
  )

  ipc.handle(
    'orcaUninstall:runStep',
    (_event, args: OrcaUninstallRunStepArgs & { planId: string }) =>
      serialize(async () => {
        if (!ORCA_UNINSTALL_STEPS.includes(args?.step)) {
          throw new Error(`Unknown uninstall step: ${String(args?.step)}`)
        }
        const approved = requireCommitted(args.planId)
        const host = createHost(store, pendingExits, approved.plan, approved.targets)
        if (args.step === 'terminal-daemon') {
          const result = await runConfirmedTerminalStep(approved, host)
          if (!result.preview.plan.terminalDaemon) {
            await reconcileExits([])
          }
          return recordResult(result)
        }
        const only = Array.isArray(args.only)
          ? args.only.filter((id): id is string => typeof id === 'string')
          : undefined
        // Same staleness guard as commit: refresh the snapshot before a step can delete.
        let approvedPlan = approved.plan
        if (
          (args.step === 'agent-hooks' || args.step === 'hook-scripts') &&
          !approvedPlan.otherOrcaBuildName
        ) {
          const freshOtherBuild = await host.findOtherOrcaBuild?.()
          if (freshOtherBuild) {
            approvedPlan = { ...approvedPlan, otherOrcaBuildName: freshOtherBuild }
          }
        }
        let plan = await runOrcaUninstallStep(approvedPlan, args.step, host, only)
        if (
          args.step === 'agent-hooks' &&
          plan.agents.every((agent) => agent.state === 'removed')
        ) {
          plan = await runOrcaUninstallStep(plan, 'hook-scripts', host)
        }
        return recordResult({ status: 'committed', preview: { ...approved, plan } })
      })
  )

  ipc.handle('orcaUninstall:finish', (_event, action: OrcaUninstallFinishAction, planId: string) =>
    serialize(async (): Promise<OrcaUninstallPlan | null> => {
      const approved = requireCommitted(planId)
      const { plan } = approved
      if (action === 'reveal-app') {
        if (plan.appPath) {
          shell.showItemInFolder(plan.appPath)
        }
        return null
      }
      if (action === 'open-windows-uninstaller' || action === 'quit') {
        const host = createHost(store, pendingExits, plan)
        const result = await prepareUninstallQuit(approved, host)
        if (result.preview.plan.terminalDaemon) {
          return (await recordResult(result)).plan
        }
        await reconcileExits([])
        if (action === 'open-windows-uninstaller') {
          await openWindowsUninstaller(plan.appPath)
        }
        app.quit()
      }
      return null
    })
  )
}
