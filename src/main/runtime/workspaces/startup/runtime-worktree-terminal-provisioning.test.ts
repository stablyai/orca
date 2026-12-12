import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createSequencedSetupAgentCommands } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  buildObservedSetupCommand,
  createSetupCompletionScanner
} from '../../orchestration/workers/launch/setup-completion-signal'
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
