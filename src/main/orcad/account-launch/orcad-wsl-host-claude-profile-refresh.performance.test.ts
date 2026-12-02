import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { wslClaudeProfile } from '../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import { provisionWslClaudeAccountProfile } from '../../claude-accounts/profiles/wsl/claude-profile-wsl-provision'
import { createWslHostClaudeProfileRefresh } from './orcad-wsl-host-claude-profile-refresh'

vi.mock('node:fs', { spy: true })
vi.mock('node:fs/promises', { spy: true })

it.skipIf(process.platform === 'win32').each([750, 7_500])(
  'skips stable WSL project config after checking %i projects and resyncs edits',
  async (size) => {
    const home = await mkdtemp(join(tmpdir(), 'orca-wsl-claude-config-'))
    try {
      const distro = 'Fixture'
      const account = 'test-account'
      const { profile } = wslClaudeProfile(home, distro, account)
      const personal = join(home, '.claude.json')
      const target = join(profile.home, '.claude.json')
      const projects = Object.fromEntries(
        Array.from({ length: size }, (_, id) => [
          `/workspace/${id}`,
          { hasTrustDialogAccepted: true }
        ])
      )
      await mkdir(join(home, '.claude'))
      await writeFile(personal, JSON.stringify({ projects }))
      expect((await provisionWslClaudeAccountProfile(home, distro, account)).warnings).toEqual([])
      const refresh = createWslHostClaudeProfileRefresh({ userHome: home })
      const env = { wslDistro: distro, claude: { CLAUDE_CONFIG_DIR: profile.home }, terminal: {} }
      await refresh(env)
      vi.mocked(readFileSync).mockClear()
      vi.mocked(readFile).mockClear()
      const configReads = () =>
        [...vi.mocked(readFileSync).mock.calls, ...vi.mocked(readFile).mock.calls].filter(
          ([path]) => path === personal || path === target
        ).length

      await refresh(env)
      await refresh(env)
      expect(configReads()).toBe(0)

      await writeFile(
        personal,
        JSON.stringify({
          projects: { ...projects, '/added-workspace': { hasTrustDialogAccepted: true } }
        })
      )
      await refresh(env)
      expect(JSON.parse(await readFile(target, 'utf8'))).toMatchObject({
        projects: { '/added-workspace': { hasTrustDialogAccepted: true } }
      })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
