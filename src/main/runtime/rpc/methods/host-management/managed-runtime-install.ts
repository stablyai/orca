// Install on the agent's chat host without a workspace; negotiate install.v1/remove.v1 and stream a snapshot followed by state revisions.

import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  ManagedRuntimeAgentParams,
  ManagedRuntimeCancelParams,
  ManagedRuntimeUnsubscribeParams
} from '#shared/rpc-contract/host-management/managed-runtime-install-params'
import { ACP_LAUNCH_SPECS, acpLaunchSpecFor } from '../../../../agent-acp/acp-launch-registry'
import type { AcpLaunchSpec, ManagedCopySettings } from '../../../../acp/launch/acp-launch-contract'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { findHostProgram, resolveAcpLaunchCommand } from '../../../../acp/launch/acp-launch-command'
import { chooseAntigravityHostProgram } from '../../../../managed-agent-cli/managed-agent-cli-choice'
import { readWindowsDiscoveryPath } from '../../../../pty/environment/windows-app-path'
import type { ManagedRuntimeProgram } from '#shared/agent-launch/installation/managed-runtime-install'
import { ManagedRuntimeInstallation } from '../../../../node-runtime/managed-runtime-installation'
import { onManagedServerUse } from '../../../../node-runtime/managed-runtime-release'
import { installFailureKind } from '../../../../node-runtime/managed-runtime-release-install'
import { track } from '../../../../telemetry/client'
import { HEALTH_SAMPLE_RATE } from '../../../../telemetry/event-sampling'
import { isAgentSessionPreSpawnError } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { stopStructuredAgentChats } from '../../../agent-session/lifecycle/structured-agent-chat-stop'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  structuredAgentHostAlternativeReady
} from '../../../agent-session/launch/structured-agent-launch-support'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { defineMethod, defineStreamingMethod, notShared } from '../../core'
import { settledModelRequirements } from '../../../../agent-cli-update/agent-cli-model-requirements'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  installedManagedAgentCommand,
  installedManagedAgentVersion,
  isManagedAgentCli,
  MANAGED_AGENT_CLI_IDS,
  managedAgentCli,
  onManagedAgentUse,
  rememberManagedAgentRelease,
  type ManagedAgentCliId
} from '../../../../managed-agent-cli/managed-agent-cli-registry'
import { isCodexAppFallback } from '#shared/shell/command-resolution/codex-app-launcher'
import { createRevisionClock, type RevisionClock } from '../../../events/revisioned-state'
import {
  managedRuntimeSubscriptionId,
  streamManagedRuntimeInstall
} from './managed-runtime-install-stream'
import { noteManagedReleasesRead, provideManagedAgentDetection } from './managed-copy-detection'
import { hasExplicitTuiLaunchCommand } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

const installations = new Map<string, ManagedRuntimeInstallation>()
const revisionClocks = new Map<string, RevisionClock>()

/** What Orca keeps for `agent`: its ACP launch's own server, its copy of the CLI, or both. */
function installationPrograms(agent: string): ManagedRuntimeProgram[] {
  const cli = isManagedAgentCli(agent)
  const server = Boolean(acpLaunchSpecFor(agent)?.managedRuntime) || !cli
  return [...(server ? (['server'] as const) : []), ...(cli ? (['cli'] as const) : [])]
}

function installationOf(
  agent: string,
  program: ManagedRuntimeProgram,
  runtime: OrcaRuntimeService
): ManagedRuntimeInstallation {
  const key = `${program}:${agent}`
  const existing = installations.get(key)
  if (existing) {
    return existing
  }
  const revisions = revisionClockFor(agent)
  const installation =
    program === 'cli' && isManagedAgentCli(agent)
      ? agentCliInstallation(agent, runtime, revisions)
      : acpInstallation(agent, runtime, revisions)
  installations.set(key, installation)
  return installation
}

function revisionClockFor(agent: string): RevisionClock {
  const clock = revisionClocks.get(agent) ?? createRevisionClock()
  revisionClocks.set(agent, clock)
  return clock
}

/** The installation `program` names, or the one Install, its status and removal act on. */
function selectedInstallation(
  agent: string,
  runtime: OrcaRuntimeService,
  program?: ManagedRuntimeProgram
): ManagedRuntimeInstallation {
  const programs = installationPrograms(agent)
  const selected =
    program && programs.includes(program) ? program : programs.includes('cli') ? 'cli' : 'server'
  return installationOf(agent, selected, runtime)
}

function noRuntimeError(agent: string): Error {
  return new Error(`Orca installs no runtime for ${agent}.`)
}

function managedRuntimeUpdatePolicy(
  runtime: OrcaRuntimeService,
  agent: string,
  spec?: AcpLaunchSpec
) {
  const allows = (
    settings: ManagedCopySettings & Partial<Pick<GlobalSettings, 'disabledTuiAgents'>>
  ): boolean =>
    (!isTuiAgent(agent) || isTuiAgentEnabled(agent, settings.disabledTuiAgents)) &&
    spec?.managedRuntimeUpdatesAllowed?.(settings) !== false
  return {
    updatesEnabled: () => allows(runtime.parts.host.requireStore().getSettings()),
    watchUpdatesEnabled: (onDisabled: () => void) =>
      runtime.parts.host.requireStore().onSettingsChanged?.((_updates, settings) => {
        if (!allows(settings)) {
          onDisabled()
        }
      }) ?? (() => undefined)
  }
}

function acpInstallation(
  agent: string,
  runtime: OrcaRuntimeService,
  revisions: RevisionClock
): ManagedRuntimeInstallation {
  const spec = acpLaunchSpecFor(agent)
  if (!spec?.managedRuntime) {
    throw noRuntimeError(agent)
  }
  const dataDirectory = getProfileUserDataPath()
  const releases = spec.managedRuntime.root(dataDirectory)
  // Use the launch's own lookup to find external runtimes.
  const findExternalCommand = async (): Promise<boolean> => {
    const settings = runtime.parts.host.requireStore().getSettings()
    const env = {
      ...(await resolveHostStructuredAgentLaunchEnvironment(agent, settings)),
      ...spec.env
    }
    try {
      const { command } = await resolveAcpLaunchCommand(spec, env, {
        commandSettings: settings,
        dataDirectory
      })
      return command !== spec.command && !isPathInsideOrEqual(releases, command)
    } catch (error) {
      // An unrunnable Command setting refuses start; it is not an external runtime copy.
      if (isAgentSessionPreSpawnError(error)) {
        return false
      }
      throw error
    }
  }
  const { launchGate, managedRuntime } = spec
  return new ManagedRuntimeInstallation(agent, managedRuntime, {
    dataDirectory,
    program: 'server',
    // New chats start on a ready host program instead, so it needs no install.
    findExternal: async () =>
      (await findExternalCommand()) ||
      (await structuredAgentHostAlternativeReady(agent, runtime.parts.host)),
    ...managedRuntimeUpdatePolicy(runtime, spec.agent, spec),
    // Chats, starts, copies, sign-ins and children not proven gone all hold the gate's fence.
    fence: (work) =>
      launchGate
        ? launchGate.run(() => stopStructuredAgentChats(agent, managedRuntime.label), work)
        : Promise.reject(new Error(`${managedRuntime.label} cannot be removed on this host.`)),
    revisions
  })
}

/** These chats run the user's own install when the host has one, so Orca's copy is the fallback. */
function agentCliInstallation(
  agent: ManagedAgentCliId,
  runtime: OrcaRuntimeService,
  revisions: RevisionClock
): ManagedRuntimeInstallation {
  const managedRuntime = managedAgentCli(agent).runtime
  const dataDirectory = getProfileUserDataPath()
  const spec = acpLaunchSpecFor(agent)
  const findExternal = async (): Promise<boolean> => {
    const settings = runtime.parts.host.requireStore().getSettings()
    if (!spec?.ignoreAgentCommandSetting && hasExplicitTuiLaunchCommand(settings, agent)) {
      return true
    }
    const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
    const homePath = env.HOME ?? env.USERPROFILE ?? homedir()
    const dirs = spec?.installDirectories({ env, homePath }) ?? []
    const found = await findHostProgram(spec?.command ?? agent, env, dirs)
    if (agent === 'antigravity') {
      const choice = await chooseAntigravityHostProgram({ ownCommand: found, env, dataDirectory })
      return choice.source === 'own'
    }
    if (found === null || isPathInsideOrEqual(managedRuntime.root(dataDirectory), found)) {
      return false
    }
    // Keep an existing Orca-managed Codex active ahead of the desktop-app fallback.
    return !(
      agent === 'codex' &&
      isCodexAppFallback(found, readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path) &&
      installedManagedAgentCommand(agent) !== null
    )
  }
  return new ManagedRuntimeInstallation(agent, managedRuntime, {
    dataDirectory,
    program: 'cli',
    findExternal,
    hostHasBuild: () => managedAgentCli(agent).available(),
    onRelease: (folder) => rememberManagedAgentRelease(agent, folder),
    ...managedRuntimeUpdatePolicy(runtime, agent),
    // No launch gate tracks these processes; stopping the agent's chats first is the closest fence.
    fence: (work) => stopStructuredAgentChats(agent, managedRuntime.label).then(work),
    revisions
  })
}

/** Each installation reclaims stale releases when created, so create them every launch, not only when a client asks. */
export function reclaimManagedRuntimeReleasesAtLaunch(runtime: OrcaRuntimeService): void {
  provideManagedAgentDetection()
  removeRetiredAgyCopies(getProfileUserDataPath())
  const agents = new Set([
    ...ACP_LAUNCH_SPECS.filter((spec) => spec.managedRuntime).map((spec) => spec.agent),
    ...MANAGED_AGENT_CLI_IDS
  ])
  for (const agent of agents) {
    for (const program of installationPrograms(agent)) {
      try {
        installationOf(agent, program, runtime)
      } catch (error) {
        console.warn(`[managed-runtime] ${agent} releases not reclaimed at launch:`, error)
      }
    }
  }
  noteManagedReleasesRead()
}

/** Orca's retired agy copies; a file Windows still holds open goes next launch. */
export function removeRetiredAgyCopies(dataDirectory: string): Promise<void[]> {
  return Promise.all(
    ['agy', 'antigravity'].map((name) =>
      removeTree(join(dataDirectory, 'agent-runtimes', name)).catch((error: unknown) =>
        console.warn(`[managed-runtime] Orca's old ${name} copy not removed yet:`, error)
      )
    )
  )
}

const AUTO_UPDATE_FIRST_CHECK_MS = 2 * 60_000
const AUTO_UPDATE_USE_THROTTLE_MS = 10 * 60_000
let autoUpdatesStarted = false
const lastUseCheck = new Map<string, number>()

/** Use is the signal a copy matters; the installation's own backoff decides whether it downloads. */
function checkForUpdateOnUse(
  key: string,
  trigger?: UpdateTrigger,
  installIfMissing?: boolean
): void {
  const now = Date.now()
  if (now - (lastUseCheck.get(key) ?? 0) >= AUTO_UPDATE_USE_THROTTLE_MS) {
    lastUseCheck.set(key, now)
    checkForUpdate(key, trigger, installIfMissing)
  }
}

const MODEL_LOOKUP_MIN_AGE_MS = 5 * 60_000
const readingModels = new Set<string>()

/** Forgets a remembered release that is, like the copy, too old for a listed model, so the check looks now. */
async function checkModelsThenUpdate(agent: 'claude' | 'codex'): Promise<void> {
  if (readingModels.has(agent)) {
    return
  }
  readingModels.add(agent)
  const { needs } = await settledModelRequirements()
  readingModels.delete(agent)
  const { runtime } = managedAgentCli(agent)
  const tooOld = (version?: string | null) =>
    version != null && compareAppVersions(version, needs[agent]) < 0
  const modelNeedsIt =
    tooOld(installedManagedAgentVersion(agent)) &&
    tooOld(runtime.pin()?.version) &&
    runtime.invalidatePin?.(MODEL_LOOKUP_MIN_AGE_MS)
  if (modelNeedsIt) {
    lastUseCheck.delete(`cli:${agent}`)
  }
  checkForUpdateOnUse(`cli:${agent}`, modelNeedsIt ? 'model_needed' : 'ordinary')
}

type UpdateTrigger = 'model_needed' | 'ordinary' | 'first_install'
type TrackedUpdateAgent = 'claude' | 'codex' | 'antigravity'
const TRACKED_KEYS: Record<string, TrackedUpdateAgent> = {
  'cli:claude': 'claude',
  'cli:codex': 'codex',
  'cli:antigravity': 'antigravity'
}

const trackManagedAgentUpdate =
  (agent: TrackedUpdateAgent, trigger: UpdateTrigger) =>
  ({
    committed,
    controller,
    failure
  }: {
    committed: boolean
    controller: AbortController
    failure?: unknown
  }) =>
    void track('managed_agent_update', {
      agent,
      trigger,
      result: committed
        ? 'updated'
        : controller.signal.aborted
          ? 'cancelled'
          : installFailureKind(failure),
      sample_rate: HEALTH_SAMPLE_RATE
    })

function checkForUpdate(
  key: string,
  trigger: UpdateTrigger = 'ordinary',
  installIfMissing = false
): void {
  const agent = TRACKED_KEYS[key]
  void installations
    .get(key)
    ?.updateIfBehind(
      agent ? trackManagedAgentUpdate(agent, trigger) : undefined,
      installIfMissing ? { installIfMissing: true } : undefined
    )
    .catch((error: unknown) => console.warn(`[managed-runtime] ${key} update check failed:`, error))
}

/** Keep Orca's own copies current without a client ever prompting: once after launch, then as they're used.
 *  Installs only add a release folder, so chats on the older one keep running it. */
export function startManagedRuntimeAutoUpdates(): void {
  if (autoUpdatesStarted) {
    return
  }
  autoUpdatesStarted = true
  // Wait out startup so the first check never competes with launching the app.
  setTimeout(() => {
    for (const key of installations.keys()) {
      checkForUpdate(key)
    }
    // A server's download is large, so a chat started during startup never begins it early.
    onManagedServerUse((agent) => checkForUpdateOnUse(`server:${agent}`))
  }, AUTO_UPDATE_FIRST_CHECK_MS).unref()
  // The release lookup itself is cached for an hour.
  onManagedAgentUse((agent, options) =>
    options?.installIfMissing
      ? checkForUpdateOnUse(`cli:${agent}`, 'first_install', true)
      : agent === 'claude' || agent === 'codex'
        ? void checkModelsThenUpdate(agent)
        : checkForUpdateOnUse(`cli:${agent}`)
  )
}

export const MANAGED_RUNTIME_INSTALL_METHODS = [
  defineStreamingMethod({
    name: 'managedRuntime.subscribe',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ManagedRuntimeAgentParams,
    handler: async ({ agent }, ctx, emit) =>
      streamManagedRuntimeInstall(agent, ctx, emit, {
        selected: async () => selectedInstallation(agent, ctx.runtime),
        all: installationPrograms(agent).map((program) =>
          installationOf(agent, program, ctx.runtime)
        ),
        revisions: revisionClockFor(agent)
      })
  }),
  defineMethod({
    name: 'managedRuntime.unsubscribe',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ManagedRuntimeUnsubscribeParams,
    handler: async (
      { agent, subscriptionId },
      ctx
    ): Promise<RpcResultByMethod['managedRuntime.unsubscribe']> => {
      ctx.runtime.parts.events.subscriptions.cleanup(
        managedRuntimeSubscriptionId(ctx.connectionId, agent, subscriptionId)
      )
      return { unsubscribed: true }
    }
  }),
  defineMethod({
    name: 'managedRuntime.install',
    ...notShared('host-admin'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ManagedRuntimeAgentParams,
    handler: async (
      { agent, program },
      { runtime }
    ): Promise<RpcResultByMethod['managedRuntime.install']> => {
      const installation = selectedInstallation(agent, runtime, program)
      const firstAgy =
        agent === 'antigravity' && installedManagedAgentVersion('antigravity') === null
      installation.install(
        firstAgy
          ? { onSettled: trackManagedAgentUpdate('antigravity', 'first_install') }
          : undefined
      )
      return installation.status()
    }
  }),
  defineMethod({
    name: 'managedRuntime.cancel',
    ...notShared('host-admin'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ManagedRuntimeCancelParams,
    handler: async (
      { agent, operationId },
      { runtime }
    ): Promise<RpcResultByMethod['managedRuntime.cancel']> => {
      // The outcome once the run has unwound: `cancelled`, or `succeeded` if it had committed.
      const running = installationPrograms(agent)
        .map((program) => installationOf(agent, program, runtime))
        .find((installation) => installation.runs(operationId))
      return await (running ?? selectedInstallation(agent, runtime)).cancel(operationId)
    }
  }),
  defineMethod({
    name: 'managedRuntime.remove',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ManagedRuntimeAgentParams,
    handler: async (
      { agent, program },
      { runtime }
    ): Promise<RpcResultByMethod['managedRuntime.remove']> => {
      // An older client names a program this host no longer has; removing another would surprise.
      if (program && !installationPrograms(agent).includes(program)) {
        throw new Error('That runtime is no longer used on this host.')
      }
      const installation = selectedInstallation(agent, runtime, program)
      installation.remove()
      return installation.status()
    }
  })
] as const
