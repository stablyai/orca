import { readFile, realpath } from 'node:fs/promises'
import type * as NodeFs from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountAccessConfigFixture } from './account-access-config.test-fixture'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { assertPreparedPtyAgentAccess } from './project-agent-access-pty'
import { assertProjectAgentAccess } from './project-agent-access'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof NodeFs>()
  return { ...fs, realpath: vi.fn(fs.realpath) }
})
const { realpath: resolvePath } = await vi.importActual<typeof NodeFs>('node:fs/promises')

it('keeps verified Windows home aliases through canonical projection and both provider deletions', async () => {
  const f = await accountAccessConfigFixture()
  const inherited = process.env
  try {
    process.env = {}
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const profile = 'C:\\synthetic\\verified-profile'
    vi.mocked(realpath).mockImplementation((file) =>
      resolvePath(file === join(profile, '.codex') ? f.codex : file)
    )
    const auth = await readFile(join(f.codex, 'auth.json'), 'utf8')
    vi.mocked(readAgentAccessFile).mockImplementation((file) =>
      file === join(profile, '.codex', 'auth.json')
        ? Promise.resolve(auth)
        : Promise.reject(Object.assign(new Error('outside synthetic settings'), { code: 'ENOENT' }))
    )
    for (const key of ['HOME', 'USERPROFILE']) {
      process.env = {}
      const checked = await assertPreparedPtyAgentAccess({
        store: f.store,
        cwd: f.cwd,
        agent: 'codex',
        command: 'codex',
        env: key === 'HOME' ? { Home: profile, UserProfile: profile } : { UserProfile: profile },
        envToDelete: [key],
        selectedCodexHomePath: null,
        skipCodexHomeEnv: false,
        stripInheritedOrcaCodexHome: false
      })
      expect(checked?.env.USERPROFILE).toBe(profile)
      expect(checked?.envToDelete).not.toContain(key)
      process.env = {
        Home: 'C:\\synthetic\\daemon-home',
        UserProfile: 'C:\\synthetic\\daemon-home'
      }
      const local = buildInheritedLocalPtyEnvironment(checked?.env, checked?.envToDelete)
      const daemon = createDaemonPtyEnvironment({
        sessionId: 'synthetic',
        cols: 80,
        rows: 24,
        env: checked?.env,
        envToDelete: checked?.envToDelete
      })
      for (const env of [local, daemon]) {
        expect(env.USERPROFILE).toBe(profile)
        expect(env.Home).toBeUndefined()
        expect(env.UserProfile).toBeUndefined()
        await expect(
          assertProjectAgentAccess({
            store: f.store,
            cwd: f.cwd,
            agent: 'codex',
            command: 'codex',
            env
          })
        ).resolves.toBeUndefined()
      }
    }
  } finally {
    process.env = inherited
    vi.restoreAllMocks()
    await f.dispose()
  }
})
