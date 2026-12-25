import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createChatTabLayoutQueue } from '../../session-tabs/chat/agent-session-tab-layout-queue'
import { applyPtyBinding } from '../../../persistence/loading-store/terminal-bindings/pty-binding-session-update'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { createSequencedSetupAgentCommands } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  buildObservedSetupCommand,
  createSetupCompletionScanner
} from '../../orchestration/workers/launch/setup-completion-signal'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import {
  provisionWorktreeTerminals,
  type WorktreeProvisionTerminalOptions
} from './runtime-worktree-terminal-provisioning'

// A terminal worker on a wait-for-setup repo runs setup through the sequenced wrapper; the runtime
// must still see that setup end, or stopping the worker reads it as finished and closes it mid-run.
it.skipIf(process.platform === 'win32')(
  'a wait-for-setup wrapped setup records its completion token and prints it when it ends',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-wrapped-setup-'))
    try {
      const runnerScriptPath = join(directory, 'setup.sh')
      writeFileSync(runnerScriptPath, 'echo installing\nexit 3\n')
      const sequenced = createSequencedSetupAgentCommands({
        runnerScriptPath,
        startupCommand: 'claude',
        platform: 'posix',
        completionToken: 'token-wrapped'
      })
      const created: WorktreeProvisionTerminalOptions[] = []
      const recorded = new Map<string, string>()
      await provisionWorktreeTerminals(
        {
          canSpawn: () => true,
          createTerminal: async (_selector, options) => {
            created.push(options)
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provisioning reads only the handle.
            return { handle: 'term_setup' } as never
          },
          setTabTitle: async () => {},
          setTabColor: async () => {},
          getPtyId: (handle) => `pty_${handle}`,
          recordSetupCompletionToken: (ptyId, token) => recorded.set(ptyId, token)
        },
        {
          worktreeSelector: 'id:wt',
          worktreeId: 'wt',
          worktreePath: directory,
          setup: { runnerScriptPath, envVars: sequenced.setupEnv ?? {}, waitForAgentStartup: true },
          hasStartupTerminal: true,
          primaryTerminalHandle: 'term_agent',
          setupCommandPlatform: 'posix',
          observeSetupCompletion: true,
          wrappedSetup: { command: sequenced.setupCommand, completionToken: 'token-wrapped' }
        }
      )
      expect(recorded.get('pty_term_setup')).toBe('token-wrapped')
      const setup = created.find((options) => options.command === sequenced.setupCommand)!
      const output = execFileSync('bash', ['-c', `${setup.command} || true`], {
        env: { ...process.env, ...setup.env },
        encoding: 'utf8'
      })
      let exitCode: number | null = null
      createSetupCompletionScanner('token-wrapped', (code) => {
        exitCode = code
      }).scan(output)
      expect(exitCode).toBe(3)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'tracked setup and its gated agent keep the terminal PATH',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-tracked-setup-path-'))
    try {
      for (const source of ['terminal', 'profile']) {
        mkdirSync(join(directory, source))
        writeFileSync(join(directory, source, 'tool'), `#!/bin/sh\necho ${source}\n`)
        chmodSync(join(directory, source, 'tool'), 0o755)
      }
      writeFileSync(
        join(directory, '.bash_profile'),
        `export PATH="${join(directory, 'profile')}:$PATH"\n`
      )
      const runnerScriptPath = join(directory, 'setup.sh')
      writeFileSync(runnerScriptPath, 'echo "setup:$(tool)"\n')
      const run = (command: string, env?: Record<string, string>): string =>
        execFileSync('bash', ['-c', command], {
          env: {
            ...process.env,
            HOME: directory,
            PATH: `${join(directory, 'terminal')}:${process.env.PATH}`,
            ...env
          },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore']
        })
      const sequenced = createSequencedSetupAgentCommands({
        runnerScriptPath,
        startupCommand: 'echo "agent:$(tool)"',
        platform: 'posix'
      })

      expect(run(buildObservedSetupCommand(runnerScriptPath, 'posix', 'token').command)).toContain(
        'setup:terminal'
      )
      expect(run(sequenced.setupCommand, sequenced.setupEnv)).toContain('setup:terminal')
      expect(run(sequenced.startupCommand, sequenced.startupEnv)).toContain('agent:terminal')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

// Binding the agent's terminal marks the default tabs applied before provisioning opens the rest.
it('an agent start keeps the default tabs after the first', async () => {
  const { runtime, store, spawn, session } = setupLayoutOwnerRuntime()
  const agent = await runtime.createTerminal(`id:${WORKTREE_ID}`, { command: 'claude' })
  const pane = parsePaneKey(agent.paneKey ?? '')
  if (!agent.paneKey || !agent.ptyId || !pane) {
    throw new Error('the agent terminal did not start')
  }
  const binding = {
    worktreeId: WORKTREE_ID,
    tabId: pane.tabId,
    leafId: pane.leafId,
    ptyId: agent.ptyId
  }
  store.setWorkspaceSession(applyPtyBinding(binding, session(), WORKTREE_ID, agent.paneKey).session)

  const provisioned = await provisionWorktreeTerminals(runtime.provisioningHost(), {
    worktreeSelector: `id:${WORKTREE_ID}`,
    worktreeId: WORKTREE_ID,
    worktreePath: '/workspace',
    defaultTabs: {
      runCommands: true,
      tabs: [
        { title: 'Agent' },
        { title: 'Git status', command: 'git status', color: '#00aaff' },
        { title: 'Notes' }
      ]
    },
    hasStartupTerminal: true,
    primaryTerminalHandle: agent.handle,
    setupCommandPlatform: 'posix'
  })

  expect(provisioned.failed).toBeUndefined()
  expect(
    session().tabsByWorktree[WORKTREE_ID]?.map(({ customTitle, color }) => [customTitle, color])
  ).toEqual([
    ['Agent', null],
    ['Git status', '#00aaff'],
    ['Notes', null]
  ])
  const [, ...configured] = spawn.mock.calls
  expect(configured.map(([args]) => 'command' in args && args.command)).toEqual([
    'git status',
    undefined
  ])
})

it.each(['terminal', 'chat', 'chat from a client'] as const)(
  "an agent %s, opened after the create, goes ahead of the create's Setup tab",
  async (surface) => {
    const { runtime, session } = setupLayoutOwnerRuntime()
    await provisionWorktreeTerminals(runtime.provisioningHost(), {
      worktreeSelector: `id:${WORKTREE_ID}`,
      worktreeId: WORKTREE_ID,
      worktreePath: '/workspace',
      setup: { runnerScriptPath: '/workspace/setup.sh', envVars: {} },
      hasStartupTerminal: false,
      callerProvidesSurface: true,
      setupCommandPlatform: 'posix'
    })
    const openChat = createChatTabLayoutQueue({
      sessionOf: session,
      hostIdOf: () => 'local',
      apply: (command) => runtime.applyLayoutCommand(command)
    })
    const openAgent = async (id: string): Promise<void> => {
      const tab = { sessionId: id, agent: 'claude', tabId: `agent-session:${id}` } as const
      if (surface === 'chat from a client') {
        await runtime.applyLayoutCommand({
          type: 'openAgentSessionTab',
          workspace: WORKTREE_ID,
          ...tab,
          // The desktop names the last tab it drew.
          afterTabId: session().tabGroups?.[WORKTREE_ID]?.[0]?.tabOrder.at(-1)
        })
        return
      }
      await (surface === 'chat'
        ? openChat([
            {
              worktreeId: WORKTREE_ID,
              change: { open: tab }
            }
          ])
        : runtime.createTerminal(`id:${WORKTREE_ID}`, { command: 'claude', launchAgent: 'claude' }))
    }
    const setupPositions = (): boolean[] =>
      (session().tabGroups?.[WORKTREE_ID]?.[0]?.tabOrder ?? []).map(
        (tabId) =>
          session().unifiedTabs?.[WORKTREE_ID]?.find((tab) => tab.id === tabId)?.customLabel ===
          'Setup'
      )

    await openAgent('first')
    expect(setupPositions()).toEqual([false, true])
    await openAgent('second')
    expect(setupPositions()).toEqual([false, true, false])
  }
)
