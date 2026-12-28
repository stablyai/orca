import { randomUUID } from 'node:crypto'
import { buildObservedSetupCommand } from '../../../../shared/agent-launch/startup/observed-setup-command'
import { createSequencedSetupAgentCommands } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  buildSetupRunnerCommand,
  getSetupRunnerCommandPlatformForPath
} from '../../../../shared/agent-launch/startup/setup-runner-command'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { errorMessage } from '../../../../shared/errors/error-message'
import { readableWslDistroHoldText } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type {
  CreateWorktreeArgs,
  CreateWorktreeResult
} from '../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { TerminalLaunchesPart } from '../../../runtime/terminal/launch/terminal-launches-part'
import type { WorkspaceCreations } from '../../../runtime/workspaces/creation/workspace-creations-contract'
import type { LocalWorktreeCreate } from './local-create-context'
import type { PreparedLocalSetup } from './local-create-setup'

export type StagedStartupResult = {
  startupTerminal?: CreateWorktreeResult['startupTerminal']
  activationSetup?: CreateWorktreeResult['setup']
  didSpawnSetup: boolean
  warning?: string
}

export function appendWorktreeCreateWarning(current: string | undefined, next: string): string {
  return current ? `${current} Also ${next[0]?.toLowerCase() ?? ''}${next.slice(1)}` : next
}

function getSetupRunnerCommandPlatformForLaunch(
  setup: CreateWorktreeResult['setup'],
  fallbackPlatform: 'windows' | 'posix'
): 'windows' | 'posix' {
  return getSetupRunnerCommandPlatformForPath(setup?.runnerScriptPath ?? '', fallbackPlatform)
}

/** Starts the startup and setup terminals; an automation's other terminals are left to the host. */
export async function startLocalCreateTerminals(
  { args, runtime, timing }: LocalWorktreeCreate,
  worktree: Worktree,
  { setup, defaultTabs }: Pick<PreparedLocalSetup, 'setup' | 'defaultTabs'>
): Promise<StagedStartupResult> {
  const stagedStartup = await timing.time('spawn_startup_terminal', () =>
    spawnLocalStartupAndSetupTerminals({
      launches: runtime.parts.launches,
      setupAutoClose: runtime.parts.workspaceCreation,
      worktree,
      startup: args.startup,
      setup,
      defaultTabs,
      createdWithAgent: args.createdWithAgent,
      automationCreate: Boolean(args.automationProvenance)
    })
  )
  if (args.automationProvenance && (setup || defaultTabs?.tabs.length)) {
    void runtime.parts.workspaceCreation.provisionManagedWorktreeTerminals(
      {
        worktreeSelector: `id:${worktree.id}`,
        worktreeId: worktree.id,
        worktreePath: worktree.path,
        ...(setup ? { setup } : {}),
        ...(defaultTabs ? { defaultTabs } : {}),
        hasStartupTerminal: false,
        setupCommandPlatform: getSetupRunnerCommandPlatformForLaunch(setup, 'posix'),
        surfaceOwner: false
      },
      worktree
    )
  }
  return stagedStartup
}

async function spawnLocalStartupAndSetupTerminals(args: {
  launches: Pick<TerminalLaunchesPart, 'createTerminal' | 'getSetupTerminalTitle'>
  setupAutoClose: Pick<
    WorkspaceCreations,
    'isSetupTabAutoCloseEnabled' | 'armSetupTabAutoClose' | 'expectSetupTabAutoClose'
  >
  worktree: Worktree
  startup: CreateWorktreeArgs['startup']
  setup: CreateWorktreeResult['setup']
  defaultTabs: CreateWorktreeResult['defaultTabs']
  createdWithAgent: CreateWorktreeArgs['createdWithAgent']
  /** An automation's create is background work: its terminals never start a stopped WSL distro. */
  automationCreate: boolean
}): Promise<StagedStartupResult> {
  const { launches, setupAutoClose, worktree, startup, defaultTabs, createdWithAgent } = args
  const userAct = args.automationCreate ? {} : { wslUserAct: true as const }
  let { setup } = args
  if (!startup || defaultTabs?.tabs.length) {
    return { didSpawnSetup: false }
  }

  let warning: string | undefined
  let startupTerminalHandle: string | null = null
  let startupTerminal: CreateWorktreeResult['startupTerminal']

  let sequencedStartup = startup
  let wrappedSetupCommandStr: string | undefined
  // Setup prints its completion line so the runtime can close its tab on success.
  const setupCompletionToken = setupAutoClose.isSetupTabAutoCloseEnabled()
    ? randomUUID()
    : undefined
  if (startup && setup?.waitForAgentStartup === true) {
    const platform = getSetupRunnerCommandPlatformForLaunch(
      setup,
      process.platform === 'win32' ? 'windows' : 'posix'
    )
    const sequenced = createSequencedSetupAgentCommands({
      runnerScriptPath: setup.runnerScriptPath,
      startupCommand: startup.command,
      ...(isTuiAgent(createdWithAgent) ? { launchAgent: createdWithAgent } : {}),
      platform,
      shell: setup.shell,
      ...(setupCompletionToken ? { completionToken: setupCompletionToken } : {})
    })
    sequencedStartup = {
      ...startup,
      command: sequenced.startupCommand,
      ...(sequenced.startupEnv ? { env: { ...startup.env, ...sequenced.startupEnv } } : {})
    }
    wrappedSetupCommandStr = sequenced.setupCommand
    setup = { ...setup, envVars: { ...setup.envVars, ...sequenced.setupEnv } }
  }

  try {
    // Git add and metadata registration must finish before runtime PTYs can safely resolve this workspace.
    const terminal = await launches.createTerminal(
      `id:${worktree.id}`,
      {
        command: sequencedStartup.command,
        ...(setup ? { claudeAgentTeamsSourceCommand: startup.command } : {}),
        env: sequencedStartup.env,
        ...(sequencedStartup.launchConfig ? { launchConfig: sequencedStartup.launchConfig } : {}),
        ...(isTuiAgent(createdWithAgent) ? { launchAgent: createdWithAgent } : {}),
        ...(sequencedStartup.viewMode ? { viewMode: sequencedStartup.viewMode } : {}),
        startupCommandDelivery: sequencedStartup.startupCommandDelivery,
        telemetry: sequencedStartup.telemetry,
        // Submitting renderer owns activation; background completion must not yank users who moved on (#9944).
        surfaceOwner: false,
        ...userAct
      },
      worktree
    )
    startupTerminalHandle = terminal.handle
    startupTerminal = {
      spawned: true,
      surface: terminal.surface
    }
  } catch (error) {
    const message = readableWslDistroHoldText(errorMessage(error))
    warning = `Failed to create the startup terminal for ${worktree.path}: ${message}`
    console.warn(`[worktree-create] ${warning}`)
    return { didSpawnSetup: false, warning }
  }

  let didSpawnSetup = false
  if (setup) {
    try {
      const setupPlatform = getSetupRunnerCommandPlatformForLaunch(
        setup,
        process.platform === 'win32' ? 'windows' : 'posix'
      )
      const observed =
        !wrappedSetupCommandStr && setupCompletionToken
          ? buildObservedSetupCommand(
              setup.runnerScriptPath,
              setupPlatform,
              setupCompletionToken,
              setup.shell
            )
          : null
      const setupCommand =
        wrappedSetupCommandStr ??
        observed?.command ??
        buildSetupRunnerCommand(setup.runnerScriptPath, setupPlatform, setup.shell)
      const setupTerminal = await launches.createTerminal(
        `id:${worktree.id}`,
        {
          title: launches.getSetupTerminalTitle(),
          command: setupCommand,
          env: { ...setup.envVars, ...observed?.env },
          activate: false,
          surfaceOwner: false,
          ...userAct
        },
        worktree
      )
      didSpawnSetup = true
      if (setupCompletionToken && setupTerminal.ptyId) {
        setupAutoClose.armSetupTabAutoClose(setupTerminal.ptyId, setupCompletionToken)
      }
    } catch (error) {
      const message = readableWslDistroHoldText(errorMessage(error))
      const nextWarning = `failed to create the setup terminal for ${worktree.path}: ${message}`
      warning = appendWorktreeCreateWarning(warning, nextWarning)
      console.warn(`[worktree-create] ${warning}`)
    }
  }

  if (setup && !didSpawnSetup && setupCompletionToken) {
    // The window starts this Setup; main arms the PTY that prints the token.
    setupAutoClose.expectSetupTabAutoClose(worktree.id, setupCompletionToken)
  }
  return {
    ...(setup && !didSpawnSetup
      ? {
          activationSetup: {
            ...setup,
            ...(setupCompletionToken ? { setupCompletionToken } : {}),
            ...(startupTerminalHandle && wrappedSetupCommandStr
              ? { command: wrappedSetupCommandStr }
              : {})
          }
        }
      : {}),
    ...(startupTerminal ? { startupTerminal } : {}),
    didSpawnSetup,
    ...(warning ? { warning } : {})
  }
}
