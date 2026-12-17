// A run's prompt the launch line cannot carry (MiniMax Code's multiline prompt in Windows cmd) is pasted
// after start; the run must record that paste's real result, not claim the line carried it.
import { describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Repo } from '../../../shared/repository/repo-types'
import type { AgentLaunchRuntime } from '../../../shared/agent-launch/startup/agent-launch-runtime'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { RuntimeTerminalCreate } from '../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TerminalCreateOptions } from '../../runtime/terminal/launch/terminal-create-options'
import type { RuntimeManagedWorktreeCreateArgs } from '../../runtime/workspaces/creation/runtime-managed-worktree-create-types'
import { OrcaRuntimeWithTerminalCreateDeduplication } from '../../runtime/terminal/launch/terminal-create-deduplication'
import { resolveAgentTerminalCreateOptions } from '../../runtime/terminal/launch/runtime-agent-terminal-startup'
import {
  buildWorktreeStartupForAgent,
  resolveWorktreeCreateAgentStartup
} from '../../runtime/workspaces/startup/runtime-worktree-agent-startup'
import { launchAutomationTerminalAgent } from './automation-terminal-launch'
import { createAutomationLaunchGate } from './automation-launch-gate'

const CMD: AgentLaunchRuntime = {
  platform: 'win32',
  pty: { shellOverride: 'cmd.exe', terminalWindowsWslDistro: null }
}
const repo: Repo = {
  id: 'r1',
  path: 'C:\\repo',
  displayName: 'repo',
  badgeColor: '#fff',
  addedAt: 1,
  connectionId: null
}
const target: AutomationRepoRunTarget = { ok: true, cwd: repo.path, repo }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exposes two real prototype methods to call on the fake runtime below
const deduplication = OrcaRuntimeWithTerminalCreateDeduplication.prototype as unknown as {
  launchAgentTerminal: OrcaRuntimeService['launchAgentTerminal']
  deliverTerminalStartupFollowup: (
    terminal: RuntimeTerminalCreate,
    opts: TerminalCreateOptions,
    adoptedStablePane: boolean
  ) => RuntimeTerminalCreate
}

type Mode = 'existing' | 'new_per_run'

function harness(
  mode: Mode,
  delivered: boolean,
  start?: {
    workspace: string
    relative: string
    onTerminalCwd: (
      cwd: string | undefined,
      automationStartDir: string | undefined
    ) => Promise<void>
  }
) {
  const deliverStartupFollowup = vi.fn(async () => delivered)
  const launchCommands: (string | undefined)[] = []
  const settings = getDefaultSettings('/home/u')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch planning reads only settings and repos
  const store = { getSettings: () => settings, getRepos: () => [repo] } as unknown as RuntimeStore
  const terminal: RuntimeTerminalCreate = {
    handle: 'term-1',
    tabId: 'tab-1',
    paneKey: 'pane-1',
    ptyId: 'pty-1',
    worktreeId: 'r1::wt1',
    title: 'Nightly'
  }
  const runtime = {
    store,
    deliverStartupFollowup,
    resolveManagedTerminalWorkspaceTarget: async () => ({
      scope: { folderWorkspace: null },
      managedWorktree: {
        id: 'r1::wt1',
        repoId: 'r1',
        path: start?.workspace ?? repo.path,
        hostId: 'local',
        displayName: 'wt1'
      }
    }),
    launchAgentTerminal(...args: Parameters<OrcaRuntimeService['launchAgentTerminal']>) {
      return deduplication.launchAgentTerminal.apply(this, args)
    },
    // The real host plan for a cmd terminal, then the host's own post-start delivery.
    async createTerminal(_selector: string, opts: TerminalCreateOptions) {
      await start?.onTerminalCwd(opts.cwd, opts.automationStartDir)
      const launch = await resolveAgentTerminalCreateOptions(
        { id: 'r1::wt1', path: repo.path, connectionId: null, repo, folderWorkspace: null },
        { ...opts, launchRuntime: CMD },
        { store, hostIdentity: 'local', toSessionOptions: () => undefined }
      )
      launchCommands.push(launch.command)
      return deduplication.deliverTerminalStartupFollowup.call(this, terminal, launch, false)
    },
    // The real create-time startup plan, then the worktree host's own post-start delivery.
    async createManagedWorktree(args: RuntimeManagedWorktreeCreateArgs) {
      const built = await resolveWorktreeCreateAgentStartup(args, (agent, prompt, _prefs, inputs) =>
        buildWorktreeStartupForAgent({
          repo,
          agent,
          ...(prompt !== undefined ? { prompt } : {}),
          ...inputs,
          settings,
          getLaunchRuntime: () => ({ platform: 'win32', shell: 'cmd', launchRuntime: CMD }),
          toSessionOptions: () => undefined
        })
      )
      launchCommands.push(built?.startup.command)
      args.onStartupTerminalCreated?.(terminal)
      if (built?.followup) {
        void deliverStartupFollowup()
      }
      return { worktree: { id: 'r1::wt2', displayName: 'wt2' }, startupTerminal: terminal }
    }
  }
  const launch = (prompt: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these launches call only the runtime methods defined above
    launchAutomationTerminalAgent(runtime as unknown as OrcaRuntimeService, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a terminal launch reads only these automation fields
      automation: {
        id: 'auto-1',
        name: 'Nightly',
        agentId: 'minimax-code',
        prompt,
        workspaceMode: mode,
        workspaceId: mode === 'existing' ? 'r1::wt1' : null,
        startDir: start?.relative,
        reuseSession: false
      } as unknown as Automation,
      run: { id: 'run-1', title: 'Nightly', scheduledFor: 0, trigger: 'scheduled' },
      target,
      runs: [],
      gate: createAutomationLaunchGate(() => true)
    })
  return { launch, deliverStartupFollowup, launchCommands }
}

it('starts the agent process inside the selected existing workspace directory', async () => {
  const workspace = await mkdtemp(join(await realpath(tmpdir()), 'orca-automation-terminal-cwd-'))
  try {
    const cwd = join(workspace, 'packages', 'app')
    await mkdir(cwd, { recursive: true })
    const observedCwds: string[] = []
    const { launch } = harness('existing', true, {
      workspace,
      relative: 'packages/app',
      onTerminalCwd: async (terminalCwd, automationStartDir) => {
        expect(automationStartDir).toBe('packages/app')
        const result = await promisify(execFile)(process.execPath, ['-p', 'process.cwd()'], {
          cwd: terminalCwd,
          windowsHide: true
        })
        observedCwds.push(result.stdout.trim())
      }
    })

    await launch('Inspect the project')

    expect(observedCwds).toEqual([cwd])
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

describe.each<Mode>(['existing', 'new_per_run'])(
  'MiniMax Code automation in Windows cmd (%s workspace)',
  (mode) => {
    it.each([
      ['LF', 'Fix the bug\nthen run the tests'],
      ['CRLF', 'Fix the bug\r\nthen run the tests'],
      ['CR', 'Fix the bug\rthen run the tests'],
      ['large', `${'line of the task\n'.repeat(4000)}done`]
    ])(
      'fails the run when its %s multiline prompt cannot be pasted after start',
      async (_, prompt) => {
        const { launch, deliverStartupFollowup, launchCommands } = harness(mode, false)

        const { delivery } = await launch(prompt)

        await expect(delivery).resolves.toEqual({
          error: "MiniMax Code started, but Orca could not send this run's prompt."
        })
        // Exactly one paste: the caller's checked one, not also the host's unobserved one.
        expect(deliverStartupFollowup).toHaveBeenCalledTimes(1)
        expect(deliverStartupFollowup).toHaveBeenCalledWith(
          'term-1',
          { agent: 'minimax-code', prompt },
          expect.objectContaining({ terminalCreation: expect.anything() })
        )
        expect(launchCommands).toHaveLength(1)
        expect(launchCommands[0]).not.toContain(prompt.split(/[\r\n]/)[0])
      }
    )

    it('records a multiline prompt the paste delivered', async () => {
      const { launch, deliverStartupFollowup } = harness(mode, true)

      await expect((await launch('a\nb')).delivery).resolves.toEqual({ error: null })
      expect(deliverStartupFollowup).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['short', 'Fix the bug'],
      ['large', 'x'.repeat(100_000)]
    ])('keeps a %s single-line prompt on the launch line with no paste', async (_, prompt) => {
      const { launch, deliverStartupFollowup, launchCommands } = harness(mode, false)

      await expect((await launch(prompt)).delivery).resolves.toEqual({ error: null })
      expect(deliverStartupFollowup).not.toHaveBeenCalled()
      expect(launchCommands[0]).toContain(prompt)
    })
  }
)
