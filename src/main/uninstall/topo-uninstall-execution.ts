import { withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'
import {
  getTopoUninstallStepStates,
  markTopoUninstallStepFailed
} from '../../shared/uninstall/topo-uninstall-steps'
import {
  TOPO_UNINSTALL_STEPS,
  type TopoUninstallPlan,
  type TopoUninstallStep
} from '../../shared/uninstall/topo-uninstall-types'
import {
  areTerminalDaemonTargetsApproved,
  UnverifiedTerminalDaemonError
} from '../daemon/launch/local-terminal-daemon-stop'
import { acquireDeferredAdmissionFence } from '../daemon/providers/lifecycle/daemon-provider-lazy-fences'
import {
  cancelDeferredDaemonProviderInit,
  waitForDrainingDaemonInits
} from '../daemon/providers/lifecycle/daemon-provider-state'
import { translateMain } from '../i18n/main-i18n'
import { cancelAndDrainPendingLocalPtySpawns } from '../providers/local-pty/local-pty-spawn-state'
import {
  acquireHostUninstallValidationFence,
  drainHostLaunches,
  markHostUninstallFenced
} from '../startup/quit/host-shutdown-state'
import { terminalDaemonEntry } from './topo-uninstall-background-processes'
import {
  buildTopoUninstallPlan,
  runTopoUninstallStep,
  type TopoUninstallHost
} from './topo-uninstall-cleanup'
import { topoUninstallErrorText } from './topo-uninstall-error-text'

const UNINSTALL_LAUNCH_DRAIN_MS = 10_000
const DAEMON_STILL_RUNNING = 'The terminal background process is still running.'

export type UninstallHost = TopoUninstallHost & {
  listTerminalDaemonTargets: () => Promise<string[]>
}

export type UninstallPreview = { plan: TopoUninstallPlan; targets: string[] }

export async function previewUninstall(
  host: UninstallHost,
  previous?: TopoUninstallPlan
): Promise<UninstallPreview> {
  let targets: string[] = []
  let detail: string | null = null
  try {
    targets = await host.listTerminalDaemonTargets()
  } catch (error) {
    detail =
      error instanceof UnverifiedTerminalDaemonError
        ? translateMain(
            'settings.uninstall.detail.unverifiedDaemon',
            'Topo could not verify the process ID. Stop the terminal background process manually.'
          )
        : topoUninstallErrorText(error)
  }
  // Derive the warning and the shutdown approval from the same observation.
  const snapshot = {
    ...host,
    isTerminalDaemonLive: async () => targets.length > 0 || detail !== null
  }
  const plan = previous
    ? { ...previous, terminalDaemon: await terminalDaemonEntry(snapshot) }
    : await buildTopoUninstallPlan(snapshot)
  if (detail !== null && plan.terminalDaemon) {
    plan.terminalDaemon = { ...plan.terminalDaemon, state: 'needs-user', detail }
  }
  return { plan, targets }
}

export type UninstallResult = { status: 'committed' | 'reconfirm'; preview: UninstallPreview }

/** Verification cannot stop a daemon or discard the identities approved before an inconclusive probe. */
export async function verifyUninstallDaemon(
  approved: UninstallPreview,
  host: UninstallHost
): Promise<UninstallResult> {
  const latest = await previewUninstall(host, approved.plan)
  if (!areTerminalDaemonTargetsApproved(latest.targets, approved.targets)) {
    return { status: 'reconfirm', preview: latest }
  }
  const { plan } = latest
  if (plan.terminalDaemon?.state === 'present') {
    plan.terminalDaemon =
      approved.plan.terminalDaemon?.state === 'error'
        ? approved.plan.terminalDaemon
        : { ...plan.terminalDaemon, state: 'error', detail: DAEMON_STILL_RUNNING }
  }
  return { status: 'committed', preview: { ...approved, plan } }
}

// With no approved targets the stop can only release verified stopped launchd jobs.
async function cleanupStoppedMacJobs(
  plan: TopoUninstallPlan,
  host: UninstallHost
): Promise<UninstallResult> {
  const preview = { plan, targets: [] }
  try {
    await host.stopTerminalDaemon()
    return { status: 'committed', preview }
  } catch (error) {
    const latest = await verifyUninstallDaemon(preview, host)
    latest.preview.plan.terminalDaemon ??= {
      location: 'launchd',
      state: 'error',
      detail: topoUninstallErrorText(error)
    }
    return latest
  }
}

export async function prepareUninstallQuit(
  approved: UninstallPreview,
  host: UninstallHost
): Promise<UninstallResult> {
  const result = await verifyUninstallDaemon(approved, host)
  return host.platform === 'darwin' && !result.preview.plan.terminalDaemon
    ? cleanupStoppedMacJobs(result.preview.plan, host)
    : result
}

export async function runConfirmedTerminalStep(
  approved: UninstallPreview,
  host: UninstallHost
): Promise<UninstallResult> {
  const { plan } = approved
  if (plan.terminalDaemon?.state === 'needs-user') {
    return verifyUninstallDaemon(approved, host)
  }
  if (!plan.terminalDaemon || plan.terminalDaemon.state === 'removed') {
    if (await host.isTerminalDaemonLive().catch(() => true)) {
      return verifyUninstallDaemon(approved, host)
    }
    if (host.platform === 'darwin' && approved.targets.length === 0) {
      return cleanupStoppedMacJobs(plan, host)
    }
    return { status: 'committed', preview: approved }
  }
  if (plan.terminalDaemon.state === 'error') {
    const latest = await verifyUninstallDaemon(approved, host)
    if (
      latest.status === 'reconfirm' ||
      latest.preview.plan.terminalDaemon?.state === 'needs-user'
    ) {
      return latest
    }
  }
  const next = await runTopoUninstallStep(plan, 'terminal-daemon', {
    ...host,
    stopTerminalDaemon: async () => {
      await host.stopTerminalDaemon()
      if (await host.isTerminalDaemonLive()) {
        throw new Error(DAEMON_STILL_RUNNING)
      }
    }
  })
  return { status: 'committed', preview: { ...approved, plan: next } }
}

async function fenceDeferredTerminalDaemon(): Promise<void> {
  markHostUninstallFenced()
  await cancelDeferredDaemonProviderInit('disconnect')
}

export async function commitTopoUninstall(
  approved: UninstallPreview,
  host: UninstallHost,
  onProgress: (plan: TopoUninstallPlan, step: TopoUninstallStep) => void
): Promise<UninstallResult> {
  const releaseHostFence = acquireHostUninstallValidationFence()
  const releaseDeferredFence = acquireDeferredAdmissionFence()
  try {
    const drained = await withTimeoutResult(
      Promise.all([cancelAndDrainPendingLocalPtySpawns(), drainHostLaunches()]),
      UNINSTALL_LAUNCH_DRAIN_MS
    )
    if (!drained.ok || !(await waitForDrainingDaemonInits())) {
      throw new Error('Terminal startup is still stopping. Try again in a moment.')
    }
    let { plan } = approved
    const latest = await previewUninstall(host, plan)
    if (
      latest.plan.terminalDaemon?.state !== plan.terminalDaemon?.state ||
      latest.targets.length !== approved.targets.length ||
      !areTerminalDaemonTargetsApproved(latest.targets, approved.targets)
    ) {
      return { status: 'reconfirm', preview: latest }
    }

    await fenceDeferredTerminalDaemon()
    for (const step of TOPO_UNINSTALL_STEPS) {
      if (
        step === 'terminal-daemon' ||
        !getTopoUninstallStepStates(plan, step).includes('present')
      ) {
        continue
      }
      onProgress(plan, step)
      try {
        plan = await runTopoUninstallStep(plan, step, host)
      } catch (error) {
        console.error(`[uninstall] step ${step} failed:`, error)
        plan = markTopoUninstallStepFailed(
          plan,
          { step },
          translateMain('settings.uninstall.stepFailed', 'Topo could not finish this step.')
        )
      }
    }
    if (plan.terminalDaemon?.state === 'present') {
      onProgress(plan, 'terminal-daemon')
    }
    return await runConfirmedTerminalStep({ ...approved, plan }, host)
  } finally {
    releaseDeferredFence()
    releaseHostFence()
  }
}
