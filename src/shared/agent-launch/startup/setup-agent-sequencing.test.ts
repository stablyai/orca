import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import {
  createSequencedSetupAgentCommands,
  matchesSetupAgentGate,
  SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from './setup-agent-sequencing'

it.skipIf(process.platform === 'win32')(
  'runs only the current startup command after the setup profile check',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-setup-gate-'))
    try {
      const runnerScriptPath = join(root, 'setup.sh')
      const profile = join(root, 'work.config.toml')
      await writeFile(runnerScriptPath, 'exit 0\n')
      const sequence = createSequencedSetupAgentCommands({
        runnerScriptPath,
        startupCommand: 'echo unverified-resume',
        platform: 'posix',
        waitTimeoutSeconds: 1
      })
      const run = (command: string, env?: Record<string, string>) =>
        runProcess({ program: 'bash', args: ['-c', command], cwd: root, env })
      const start = async (env: Record<string, string>) => {
        expect((await run(sequence.setupCommand, sequence.setupEnv)).code).toBe(0)
        return run(sequence.startupCommand, env)
      }

      const missingStartup = { ...sequence.startupEnv }
      delete missingStartup[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
      await expect(start(missingStartup)).resolves.toMatchObject({ code: 1, stdout: '' })

      const rewritten = {
        ...sequence.startupEnv,
        [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: 'echo fresh-start',
        [`${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_0`]: profile
      }
      expect(matchesSetupAgentGate(rewritten, sequence.startupCommand)).toBe(true)
      await expect(start(rewritten)).resolves.toMatchObject({ code: 1, stdout: '' })
      await writeFile(profile, 'model="m"\n')
      await expect(start(rewritten)).resolves.toMatchObject({ code: 0, stdout: 'fresh-start\n' })
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  }
)
