import { basename } from 'node:path'
import { expect, it } from 'vitest'
import { runEnvironmentDoctor, type EnvironmentDoctorDeps } from './environment-doctor'

// A setup script can exit 0 from its SIGTERM cleanup without finishing the install.
it.each([
  { code: 0, timedOut: true, status: 'fail', ok: false },
  { code: 0, timedOut: false, status: 'pass', ok: true },
  { code: 1, timedOut: false, status: 'fail', ok: false }
])(
  'gates setup on completion and exit code (code=$code, timedOut=$timedOut)',
  async ({ code, timedOut, status, ok }) => {
    const deps: EnvironmentDoctorDeps = {
      platform: process.platform,
      prepare: async () => {},
      isDirectory: async () => true,
      readFile: async (path) =>
        basename(path) === 'orca.yaml' ? 'scripts:\n  setup: npm ci\n' : null,
      exists: async () => false,
      freeBytes: async () => 10 * 1024 ** 3,
      findCommands: async (commands) => new Set(commands),
      detectAgents: async () => [],
      run: async () => ({
        code: 128,
        stdout: '',
        stderr: 'fatal: not a git repository',
        timedOut: false
      }),
      runSetupScript: async () => ({ code, timedOut, stdout: '', stderr: '' })
    }
    const result = await runEnvironmentDoctor({ worktreePath: '/project', runSetup: true }, deps)
    const setup = result.checks.find((entry) => entry.id === 'setup.run')
    expect({ status: setup?.status, ok: result.ok }).toEqual({ status, ok })
  }
)
