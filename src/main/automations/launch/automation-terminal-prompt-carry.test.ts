// A run's prompt the launch line cannot carry (MiniMax Code's multiline prompt in Windows cmd) is pasted
// after start; the run must record that paste's real result, not claim the line carried it.
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { describe, expect, it, vi } from 'vitest'
import { npmProgNodeShim } from '../../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'
import { getPowerShellAgentWrappers } from '../../../shared/shell/launch/agents/powershell-agent-wrappers'
import { getPowerShellOmpShellWrapper } from '../../pty/shell-startup/omp-shell-wrapper'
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
import { buildWorktreeStartupForAgent } from '../../runtime/workspaces/startup/runtime-worktree-agent-startup'
import { resolveWorktreeCreateAgentStartup } from '../../runtime/workspaces/startup/runtime-worktree-create-agent-startup'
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

function harness(mode: Mode, delivered: boolean, agentId: 'minimax-code' | 'omp' = 'minimax-code') {
  const launchRuntime: AgentLaunchRuntime =
    agentId === 'omp'
      ? {
          platform: 'win32',
          pty: { shellOverride: 'powershell.exe', terminalWindowsWslDistro: null }
        }
      : CMD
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
        path: repo.path,
        hostId: 'local',
        displayName: 'wt1'
      }
    }),
    launchAgentTerminal(...args: Parameters<OrcaRuntimeService['launchAgentTerminal']>) {
      return deduplication.launchAgentTerminal.apply(this, args)
    },
    // The real host plan, then the host's own post-start delivery.
    async createTerminal(_selector: string, opts: TerminalCreateOptions) {
      const launch = await resolveAgentTerminalCreateOptions(
        { id: 'r1::wt1', path: repo.path, connectionId: null, repo, folderWorkspace: null },
        { ...opts, launchRuntime },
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
          getLaunchRuntime: () => ({
            platform: 'win32',
            shell: agentId === 'omp' ? 'powershell' : 'cmd',
            launchRuntime
          }),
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
        agentId,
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

const OMP_CLI = 'node_modules\\@oh-my-pi\\pi-coding-agent\\dist\\cli.js'
const NPM_OMP_CMD = npmProgNodeShim(OMP_CLI)
  .replaceAll('node.exe', 'bun.exe')
  .replace('_prog=node"', '_prog=bun"')

/** Runs the automation's launch line in Windows PowerShell against an installed omp.cmd. */
async function runOmpCmd(mode: Mode, prompt: string, ompCmd: string) {
  const root = await mkdtemp(join(tmpdir(), 'orca omp '))
  try {
    const bun = join(root, 'bun.exe')
    const config = join(root, 'fresh.yml')
    const extension = join(root, 'status.ts')
    await link(process.execPath, bun).catch(() => copyFile(process.execPath, bun))
    await mkdir(dirname(join(root, OMP_CLI)), { recursive: true })
    await writeFile(join(root, 'omp.cmd'), ompCmd)
    await writeFile(
      join(root, OMP_CLI),
      "require('fs').writeFileSync('argv.json', JSON.stringify(process.argv.slice(2)))"
    )
    await writeFile(config, 'autoResume: false\n')
    await writeFile(extension, '')
    const { launch, launchCommands, deliverStartupFollowup } = harness(mode, false, 'omp')
    await expect((await launch(prompt)).delivery).resolves.toEqual({ error: null })
    expect(deliverStartupFollowup).not.toHaveBeenCalled()
    const result = await runProcess({
      program: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        [
          '$env:PATH = "$PWD;$env:PATH"',
          getPowerShellOmpShellWrapper(),
          getPowerShellAgentWrappers(),
          launchCommands[0],
          'exit $LASTEXITCODE'
        ].join('\n')
      ],
      cwd: root,
      env: { ...process.env, ORCA_OMP_FRESH_CONFIG: config, ORCA_OMP_STATUS_EXTENSION: extension }
    })
    const argv: unknown = JSON.parse(
      await readFile(join(root, 'argv.json'), 'utf8').catch(() => 'null')
    )
    return { result, argv, flags: ['--extension', extension, '--config', config] }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

// Only the receiving process can tell whether cmd.exe cut the prompt at the first newline.
describe.skipIf(process.platform !== 'win32').each<Mode>(['existing', 'new_per_run'])(
  'multiline OMP automation in Windows PowerShell (%s workspace)',
  (mode) => {
    it('delivers one intact prompt to npm OMP', async () => {
      const prompt = 'First "paragraph" & $HOME\r\n\r\nSecond paragraph %PATH% \\'

      const { result, argv, flags } = await runOmpCmd(mode, prompt, NPM_OMP_CMD)

      expect(result.code, result.stderr).toBe(0)
      expect(argv).toEqual([...flags, '--', prompt])
    })

    it('refuses a batch file it cannot read instead of running half the prompt', async () => {
      const ompCmd = `@"%~dp0bun.exe" "%~dp0${OMP_CLI}" %*\r\n`

      const { result, argv } = await runOmpCmd(mode, 'First\n\nSecond', ompCmd)

      expect(result.code, result.stderr).toBe(127)
      expect(argv).toBeNull()
      // Windows PowerShell wraps redirected errors at the console width.
      expect(result.stderr.replace(/\s+/g, '')).toContain('cutsmulti-lineprompts')
    })
  }
)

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
