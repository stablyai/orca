import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ClaudeProfileSettingsRefresher } from './profiles/setup/claude-profile-settings-refresh'

it('refreshes only host-managed profiles that exist on disk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-runtime-auth-'))
  try {
    const systemHome = join(root, 'system')
    const dataRoot = join(root, 'data')
    mkdirSync(systemHome)
    writeFileSync(join(systemHome, 'settings.json'), '{}')
    for (const accountId of ['host-account', 'wsl-account', 'orphan-account']) {
      mkdirSync(join(dataRoot, 'claude-profiles', accountId, 'home'), { recursive: true })
    }
    const prepareAccount = vi.fn(async (accountId: string) =>
      join(dataRoot, 'claude-profiles', accountId, 'home')
    )
    const ref = new ClaudeProfileSettingsRefresher(
      dataRoot,
      () => [{ id: 'host-account' }, { id: 'wsl-account', managedAuthRuntime: 'wsl' as const }],
      { systemDefaultHome: () => systemHome, prepareAccount }
    )

    await ref.refresh()

    expect(prepareAccount).toHaveBeenCalledTimes(1)
    expect(prepareAccount).toHaveBeenCalledWith('host-account', 'refresh')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
