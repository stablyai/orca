import { randomUUID } from 'node:crypto'
import {
  NO_CREATE_WARNING,
  type CreateWarning
} from '../../../../shared/worktree/creation/create-warning-details'
import { appendTerminalStartFailure } from './terminal-start-failure-warning'
import { paneIdentity } from '../../terminal/identity/runtime-terminal-pane-identity'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { shouldSeedWorktreePrimaryTerminal } from '../../../../shared/worktree/creation/worktree-first-surface'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { createSequencedSetupAgentCommands } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { getSetupRunnerCommandPlatformForPath } from '../../../../shared/agent-launch/startup/setup-runner-command'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import { ownerSurfacing } from '../../terminal/launch/terminal-presentation'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'
import type { WorktreeTerminalProvisioningArgs } from './runtime-worktree-terminal-provisioning'

export type RuntimeLocalWorktreeTerminalPorts = {
  canSpawn: boolean
  provisionInBackground?: () => boolean
  createTerminal: (
    selector: string,
    options: TerminalCreateOptions
  ) => Promise<RuntimeTerminalCreate>
  pasteDraft: (handle: string, draft: WorktreeStartupDraftPaste) => void
  sendFollowup: (
    handle: string,
    followup: WorktreeStartupFollowup,
    terminal: RuntimeTerminalCreate
  ) => void
  provision: (
    options: WorktreeTerminalProvisioningArgs
  ) => Promise<{ setupSpawned: boolean; setupTerminalHandle: string | null }>
  activate: (
    repoId: string,
    worktreeId: string,
    startup?: WorktreeStartupLaunch,
    // Only work main tried to start and failed; the host window retries it where the user sees it.
    failedSetup?: CreateWorktreeResult['setup'],
    failedDefaultTabs?: CreateWorktreeResult['defaultTabs'],
    providesInitialSurface?: boolean
  ) => void
}

export type RuntimeLocalWorktreeTerminalStartupResult = {
  createWarning: CreateWarning
  returnedSetup?: CreateWorktreeResult['setup']
  didSpawnSetup: boolean
  didSpawnStartup: boolean
  setupTerminalHandle: string | null
  startupTerminalHandle: string | null
  startupTerminalTabId: string | null
  startupTerminalPaneKey: string | null
  startupTerminalPtyId: string | null
}

export async function startRuntimeLocalWorktreeTerminals(args: {
  request: Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>
  repo: Pick<Repo, 'id'>
  worktree: Worktree
  setup?: CreateWorktreeResult['setup']
  defaultTabs?: CreateWorktreeResult['defaultTabs']
  startup?: WorktreeStartupLaunch
  startupFollowup?: WorktreeStartupFollowup
  /** What a host-built startup was quoted for, or the repair error it fails with. */
  startupLaunchRuntime?: AgentLaunchRuntime | Error
  createdWithAgent?: TuiAgent
  promisedAgentChat?: boolean
  draftPaste?: WorktreeStartupDraftPaste
  /** Earlier create notes; terminal failures are appended after them. */
  createWarning?: CreateWarning
  ports: RuntimeLocalWorktreeTerminalPorts
}): Promise<RuntimeLocalWorktreeTerminalStartupResult> {
  const { request, repo, worktree, defaultTabs, startup, ports } = args
  let { setup } = args
  const shouldActivate = request.activate === true || request.runHooks === true
  let createWarning = args.createWarning ?? NO_CREATE_WARNING
  let didSpawnStartup = false
  let didSpawnSetup = false
  let setupTerminalHandle: string | null = null
  let startupTerminalHandle: string | null = null
  let startupTerminalTabId: string | null = null
  let startupTerminalPaneKey: string | null = null
  let startupTerminalPtyId: string | null = null
  let sequencedStartup = startup
  let wrappedSetup: WorktreeTerminalProvisioningArgs['wrappedSetup']
  if (startup && setup?.waitForAgentStartup === true) {
    const platform = setupPlatform(setup, process.platform === 'win32' ? 'windows' : 'posix')
    const completionToken = request.observeSetupCompletion ? randomUUID() : undefined
    const sequenced = createSequencedSetupAgentCommands({
      runnerScriptPath: setup.runnerScriptPath,
      startupCommand: startup.command,
      platform,
      shell: setup.shell,
      ...(completionToken ? { completionToken } : {})
    })
    sequencedStartup = {
      ...startup,
      command: sequenced.startupCommand,
      ...(sequenced.startupEnv ? { env: { ...startup.env, ...sequenced.startupEnv } } : {})
    }
    wrappedSetup = {
      command: sequenced.setupCommand,
      ...(completionToken ? { completionToken } : {})
    }
    setup = { ...setup, envVars: { ...setup.envVars, ...sequenced.setupEnv } }
  }

  // Main owns failed agent startup too, keeping its reason visible without a terminal service.
  if (sequencedStartup && (ports.canSpawn || ORCA_LAYOUT_OWNER_IS_MAIN)) {
    let terminal: RuntimeTerminalCreate | undefined
    // Why only the create: a spawned terminal must never be reported as failed (or retried) because a later callback threw.
    try {
      const launchRuntime = args.startupLaunchRuntime
      if (launchRuntime instanceof Error && !ORCA_LAYOUT_OWNER_IS_MAIN) {
        throw launchRuntime
      }
      terminal = await ports.createTerminal(`id:${worktree.id}`, {
        command: sequencedStartup.command,
        ...(request.startupCwd ? { cwd: request.startupCwd } : {}),
        ...paneIdentity(request.startupPaneKey),
        ...(request.startupTitle ? { title: request.startupTitle } : {}),
        ...(setup && startup ? { claudeAgentTeamsSourceCommand: startup.command } : {}),
        env: sequencedStartup.env,
        ...(sequencedStartup.launchConfig ? { launchConfig: sequencedStartup.launchConfig } : {}),
        ...(args.createdWithAgent ? { launchAgent: args.createdWithAgent } : {}),
        ...(launchRuntime instanceof Error
          ? { startFailure: launchRuntime }
          : launchRuntime
            ? { launchRuntime }
            : {}),
        ...(sequencedStartup.viewMode ? { viewMode: sequencedStartup.viewMode } : {}),
        startupCommandDelivery: sequencedStartup.startupCommandDelivery,
        telemetry: sequencedStartup.telemetry,
        // Keep failed starts visible in their panes.
        ...(ORCA_LAYOUT_OWNER_IS_MAIN ? { keepPaneOnStartFailure: true as const } : {}),
        ...ownerSurfacing(shouldActivate)
      })
    } catch (error) {
      createWarning = appendTerminalStartFailure(
        createWarning,
        worktree.path,
        'startup',
        error,
        args.createdWithAgent
      )
    }
    if (terminal) {
      didSpawnStartup = true
      startupTerminalHandle = terminal.handle
      startupTerminalTabId = terminal.tabId ?? null
      startupTerminalPaneKey = terminal.paneKey ?? null
      startupTerminalPtyId = terminal.ptyId ?? null
      try {
        request.onStartupTerminalCreated?.(terminal)
        if (args.draftPaste) {
          ports.pasteDraft(terminal.handle, args.draftPaste)
        }
        if (args.startupFollowup) {
          ports.sendFollowup(terminal.handle, args.startupFollowup, terminal)
        }
      } catch (error) {
        console.warn('[worktree-create] startup follow-up failed:', error)
      }
    }
  }

  // Failed agents retain their pane; do not seed an extra shell.
  const startupPaneHeld =
    didSpawnStartup || (ORCA_LAYOUT_OWNER_IS_MAIN && Boolean(sequencedStartup))
  if (shouldActivate) {
    // The host's activation window may be a different viewer from the caller of a plain create.
    const provisionInBackground =
      ports.provisionInBackground?.() === true ||
      (!sequencedStartup &&
        !setup &&
        !defaultTabs &&
        request.terminalImageViewerSupported !== undefined)
    // Legacy failure hands provisioning to the window, which needs the agent tab first; main provisioning would consume that slot.
    const agentStartFailed = Boolean(sequencedStartup && ports.canSpawn && !didSpawnStartup)
    // Main provisions even without an open window; no window takes over.
    if (!ORCA_LAYOUT_OWNER_IS_MAIN && agentStartFailed && !provisionInBackground) {
      ports.activate(repo.id, worktree.id, startup, setup, defaultTabs)
    } else {
      let failedSetup: CreateWorktreeResult['setup']
      const runtimeWillProvision =
        ports.canSpawn &&
        (request.awaitTerminalProvisioning === true ||
          provisionInBackground ||
          Boolean(setup || defaultTabs))
      if (runtimeWillProvision) {
        const provisioned = await ports.provision({
          ...provisionArgs(
            { ...args, setup },
            startupTerminalHandle,
            startupPaneHeld,
            wrappedSetup
          ),
          ...ownerSurfacing(!provisionInBackground)
        })
        didSpawnSetup = provisioned.setupSpawned
        setupTerminalHandle = provisioned.setupTerminalHandle
        if (setup && !didSpawnSetup) {
          failedSetup = {
            ...setup,
            ...(didSpawnStartup && wrappedSetup ? { command: wrappedSetup.command } : {})
          }
        }
      }
      ports.activate(
        repo.id,
        worktree.id,
        // Main retains failed startup presentation, not the window.
        ORCA_LAYOUT_OWNER_IS_MAIN ? undefined : startup && !didSpawnStartup ? startup : undefined,
        ORCA_LAYOUT_OWNER_IS_MAIN ? undefined : failedSetup,
        undefined,
        ...(args.promisedAgentChat && !startup ? ([true] as const) : [])
      )
    }
  } else if (ports.canSpawn && (setup || defaultTabs || didSpawnStartup)) {
    const provisioning = ports.provision({
      ...provisionArgs({ ...args, setup }, startupTerminalHandle, startupPaneHeld, wrappedSetup),
      surfaceOwner: false
    })
    if (request.awaitTerminalProvisioning) {
      const provisioned = await provisioning
      didSpawnSetup = provisioned.setupSpawned
      setupTerminalHandle = provisioned.setupTerminalHandle
    } else {
      void provisioning
      if (setup) {
        didSpawnSetup = true
      }
    }
  } else if (
    ports.canSpawn &&
    shouldSeedWorktreePrimaryTerminal({
      hasPrimarySurface: startupPaneHeld,
      callerProvidesSurface: callerProvidesInitialSurface(args)
    })
  ) {
    try {
      await ports.createTerminal(`id:${worktree.id}`, { surfaceOwner: false })
    } catch (error) {
      createWarning = appendTerminalStartFailure(createWarning, worktree.path, 'initial', error)
    }
  }
  const returnedSetup = didSpawnSetup
    ? undefined
    : setup
      ? {
          ...setup,
          ...(didSpawnStartup && wrappedSetup ? { command: wrappedSetup.command } : {})
        }
      : undefined
  return {
    createWarning,
    ...(returnedSetup ? { returnedSetup } : {}),
    didSpawnSetup,
    didSpawnStartup,
    setupTerminalHandle,
    startupTerminalHandle,
    startupTerminalTabId,
    startupTerminalPaneKey,
    startupTerminalPtyId
  }
}

function provisionArgs(
  args: Parameters<typeof startRuntimeLocalWorktreeTerminals>[0],
  primaryTerminalHandle: string | null,
  hasStartupTerminal: boolean,
  wrappedSetup: WorktreeTerminalProvisioningArgs['wrappedSetup']
): WorktreeTerminalProvisioningArgs {
  return {
    worktreeSelector: `id:${args.worktree.id}`,
    worktreeId: args.worktree.id,
    worktreePath: args.worktree.path,
    ...(args.setup ? { setup: args.setup } : {}),
    ...(args.defaultTabs ? { defaultTabs: args.defaultTabs } : {}),
    primaryTerminalHandle,
    hasStartupTerminal,
    ...(args.request.setupOnly !== undefined ? { setupOnly: args.request.setupOnly } : {}),
    callerProvidesSurface: callerProvidesInitialSurface(args),
    startupNeedsTerminal: args.startup !== undefined,
    setupCommandPlatform: setupPlatform(args.setup, 'posix'),
    observeSetupCompletion: args.request.observeSetupCompletion,
    ...(wrappedSetup ? { wrappedSetup } : {})
  }
}

function callerProvidesInitialSurface(
  args: Parameters<typeof startRuntimeLocalWorktreeTerminals>[0]
): boolean {
  // Background agent creates already leave their initial surface to the caller.
  return (
    args.promisedAgentChat === true ||
    (args.createdWithAgent !== undefined &&
      args.request.activate !== true &&
      args.request.runHooks !== true)
  )
}

function setupPlatform(
  setup: CreateWorktreeResult['setup'],
  fallback: 'windows' | 'posix'
): 'windows' | 'posix' {
  return getSetupRunnerCommandPlatformForPath(setup?.runnerScriptPath ?? '', fallback)
}
