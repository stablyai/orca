import { randomUUID } from 'node:crypto'
import type {
  WorktreeSetupLaunch,
  WorktreeStartupLaunch
} from '../../../../shared/worktree/creation/launch-types'
import { createSequencedSetupAgentCommands } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { getSetupRunnerCommandPlatformForPath } from '../../../../shared/agent-launch/startup/setup-runner-command'

type Ports = {
  autoCloses?: () => boolean
  expectSetupAutoClose?: (worktreeId: string, token: string) => void
}

/** This host's own setting decides, so every command and watcher of the Setup shares one token. */
export function withAutoCloseToken<S extends WorktreeSetupLaunch | undefined>(
  setup: S,
  ports: Ports
): S {
  return setup && ports.autoCloses?.() ? { ...setup, setupCompletionToken: randomUUID() } : setup
}

/** A Setup handed to the window to start: main must find its PTY by the token it prints. */
export function expectAutoCloseSetup(
  ports: Ports,
  worktreeId: string,
  setup: WorktreeSetupLaunch | undefined
): void {
  if (setup?.setupCompletionToken) {
    ports.expectSetupAutoClose?.(worktreeId, setup.setupCompletionToken)
  }
}

/** Gates the agent behind Setup; the Setup command prints `setup.setupCompletionToken`, else a token for an observing caller. */
export function sequenceAgentAfterSetup(
  setup: WorktreeSetupLaunch,
  startup: WorktreeStartupLaunch,
  observeSetupCompletion: boolean | undefined
): {
  startup: WorktreeStartupLaunch
  setup: WorktreeSetupLaunch
  wrappedSetup: { command: string; completionToken?: string }
} {
  const completionToken =
    setup.setupCompletionToken ?? (observeSetupCompletion ? randomUUID() : undefined)
  const sequenced = createSequencedSetupAgentCommands({
    runnerScriptPath: setup.runnerScriptPath,
    startupCommand: startup.command,
    platform: getSetupRunnerCommandPlatformForPath(
      setup.runnerScriptPath,
      process.platform === 'win32' ? 'windows' : 'posix'
    ),
    shell: setup.shell,
    ...(completionToken ? { completionToken } : {})
  })
  return {
    startup: {
      ...startup,
      command: sequenced.startupCommand,
      ...(sequenced.startupEnv ? { env: { ...startup.env, ...sequenced.startupEnv } } : {})
    },
    setup: { ...setup, envVars: { ...setup.envVars, ...sequenced.setupEnv } },
    wrappedSetup: {
      command: sequenced.setupCommand,
      ...(completionToken ? { completionToken } : {})
    }
  }
}

/** A Setup handed to the window to start: this host's setting mints (or keeps) the token and expects its marker. */
export function attachExpectedSetupAutoCloseToken<S extends WorktreeSetupLaunch | undefined>(
  runtime: {
    isSetupTabAutoCloseEnabled: () => boolean
    expectSetupTabAutoClose: (worktreeId: string, token: string) => void
  },
  worktreeId: string,
  setup: S
): S {
  if (!setup || !runtime.isSetupTabAutoCloseEnabled()) {
    return setup
  }
  const setupCompletionToken = setup.setupCompletionToken ?? randomUUID()
  runtime.expectSetupTabAutoClose(worktreeId, setupCompletionToken)
  return { ...setup, setupCompletionToken }
}
