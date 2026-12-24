// A run's prompt the launch line cannot carry (MiniMax Code's multiline prompt in Windows cmd) is pasted
// after start; the run must record that paste's real result, not claim the line carried it.
import { describe, expect, it, vi } from 'vitest'
import { detectAgentCommandsOnHost } from '../../preflight/agent-command-detection'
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

vi.mock('../../preflight/agent-command-detection', () => ({ detectAgentCommandsOnHost: vi.fn() }))
vi.mock('../../preflight/managed-agent-detection', () => ({
  readInstalledManagedAgents: async () => []
}))
vi.mock('../../ipc/command-path/agent-detection-shell-path', () => ({
  hydrateShellPathForAgentDetection: async () => {}
}))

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

function harness(mode: Mode, delivered: boolean, dshCommands?: string[]) {
  if (dshCommands) {
    vi.mocked(detectAgentCommandsOnHost).mockResolvedValueOnce(new Set(dshCommands))
  }
  const deliverStartupFollowup = vi.fn(async () => delivered)
  const launchCommands: (string | undefined)[] = []
  const settings = getDefaultSettings('/home/u')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch planning reads only settings and repos
  const store = {
    getSettings: () => settings,
    getRepos: () => [repo],
    getProjects: () => []
  } as unknown as RuntimeStore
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
    requireStore: () => store,
    deliverStartupFollowup,
    resolveManagedTerminalWorkspaceTarget: async () => ({
      scope: { folderWorkspace: null },
      managedWorktree: {
        id: 'r1::wt1',
        repoId: 'r1',
        path: repo.path,
        hostId: 'local',
        displayName: 'wt1'
      }
    }),
    launchAgentTerminal(...args: Parameters<OrcaRuntimeService['launchAgentTerminal']>) {
      return deduplication.launchAgentTerminal.apply(this, args)
    },
    // The real host plan for a cmd terminal, then the host's own post-start delivery.
    async createTerminal(_selector: string, opts: TerminalCreateOptions) {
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
        agentId: dshCommands ? 'dsh' : 'minimax-code',
        prompt,
        workspaceMode: mode,
        workspaceId: mode === 'existing' ? 'r1::wt1' : null,
        reuseSession: false
      } as unknown as Automation,
      run: { id: 'run-1', title: 'Nightly', scheduledFor: 0, trigger: 'scheduled' },
      target,
      runs: [],
      gate: createAutomationLaunchGate(() => true)
    })
  return { launch, deliverStartupFollowup, launchCommands }
}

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

describe.each<Mode>(['existing', 'new_per_run'])(
  'DSH terminal automation (%s workspace)',
  (mode) => {
    it('rejects a chat-only installation before starting a terminal', async () => {
      const { launch, launchCommands } = harness(mode, false, ['dsh'])
      await expect(launch('Check the build')).rejects.toThrow(/dsh-tui/)
      expect(launchCommands).toEqual([])
    })

    it('delivers the prompt when the terminal agent is installed', async () => {
      const { launch } = harness(mode, true, ['dsh', 'dsh-tui'])
      const { delivery } = await launch('Check the build')
      await expect(delivery).resolves.toEqual({ error: null })
    })
  }
)
