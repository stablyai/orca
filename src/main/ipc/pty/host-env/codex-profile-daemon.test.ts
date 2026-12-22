import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createDaemonPtyEnvironment } from '../../../daemon/pty-subprocess/spawn-environment'
import { assemblePtySpawnEnvDeletions } from '../spawn/spawn-env-deletions'
import { assertCodexProfileFileForLaunch } from './codex-profile-launch-check'

it('retains the verified user home when a persistent daemon remembers it as its own overlay', async () => {
  const home = await mkdtemp(join(tmpdir(), 'codex-daemon-'))
  try {
    await writeFile(join(home, 'work.config.toml'), 'model="local"')
    const env = await assertCodexProfileFileForLaunch({
      launchCommand: 'codex -p work',
      env: { CODEX_HOME: home },
      selectedCodexHomePath: null,
      isDaemonHostSpawn: true,
      shell: 'posix',
      cwd: home
    })
    const launch = assemblePtySpawnEnvDeletions({
      env,
      callerEnvToDelete: undefined,
      agentTeamsEnvToDelete: [],
      isDaemonHostSpawn: true,
      connectionId: undefined,
      skipCodexHomeEnv: false,
      stripInheritedOrcaCodexHome: true,
      codexResumeHomeSelected: false,
      settings: undefined
    })
    vi.stubEnv('ORCA_CODEX_HOME', home)
    const child = createDaemonPtyEnvironment({ sessionId: 'pane', cols: 80, rows: 24, ...launch })
    expect(child.CODEX_HOME).toBe(home)
    expect(child.ORCA_CODEX_HOME).toBeUndefined()
    expect(child.ORCA_VERIFIED_CODEX_HOME).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
