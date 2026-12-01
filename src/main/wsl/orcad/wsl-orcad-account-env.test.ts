import { expect, it } from 'vitest'
import { isWslUserActFor } from '../discovery/wsl-user-act-scope'
import {
  withWslOrcadAccountEnv,
  type WslOrcadAccountEnvDependencies
} from './wsl-orcad-account-env'

it('does not grant a paired passive restore permission to start WSL without spawnIntent', async () => {
  const platform = process.platform
  const distro = 'OrcaQA'
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const approvals: boolean[] = []
    const dependencies: WslOrcadAccountEnvDependencies = {
      prepareClaudeLaunch: async () => {
        throw new Error('This test launches Codex')
      },
      claudeTerminalEnv: () => ({}),
      prepareCodexHome: async () => {
        approvals.push(isWslUserActFor(distro))
        return '/home/qa/.codex'
      },
      managedAccountSelected: () => true,
      accountNotApplied: () => {}
    }
    const call = {
      environmentId: 'wsl-host',
      method: 'terminal.create',
      params: { launchAgent: 'codex' },
      hostSupports: async () => 'unsupported' as const
    }
    const passive = await withWslOrcadAccountEnv(
      { ...call, wslPassiveRestore: true },
      dependencies,
      () => distro
    )
    const explicit = await withWslOrcadAccountEnv(call, dependencies, () => distro)
    expect(passive).toEqual(explicit)
    expect(approvals).toEqual([false, true])
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})
