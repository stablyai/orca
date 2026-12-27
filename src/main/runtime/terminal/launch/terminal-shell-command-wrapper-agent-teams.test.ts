import { expect, it, vi } from 'vitest'
import {
  REPO,
  WORKTREE_ID,
  TAB_ID,
  LEAF_A,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'

it('does not treat a shell command wrapper as Agent Teams setup sequencing', async () => {
  const fixture = await setupMainOwnedWorkspace({
    settings: {
      claudeAgentTeamsMode: 'in-process',
      shellCommandWrapper: 'devenv shell -- $CMD'
    }
  })
  const { runtime } = fixture
  const spawn = vi.fn<NonNullable<RuntimePtyController['spawn']>>(async () => {
    fixture.bindPane(TAB_ID, LEAF_A, 'pty-bg')
    return { id: 'pty-bg' }
  })
  vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: WORKTREE_ID,
    path: REPO.path,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  runtime.setPtyController({
    spawn,
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })

  await runtime.parts.launches.createTerminal(`id:${WORKTREE_ID}`, {
    tabId: TAB_ID,
    leafId: LEAF_A,
    command: "claude 'hello'",
    launchConfig: {
      agentCommand: 'claude',
      agentArgs: '',
      agentEnv: {}
    }
  })

  const launched = spawn.mock.calls[0]?.[0]

  // Why: wrapper alone must not queue SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
  // (which would spawn the unenhanced source command and drop teammate mode).
  expect(launched.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]).toBeUndefined()
  expect(launched.command).toBe("devenv shell -- claude --teammate-mode in-process 'hello'")
  expect(launched.env?.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1')
})
