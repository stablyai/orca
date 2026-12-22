import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  WSL_CLAUDE_PROFILE_HELPER_FILENAME,
  WSL_CODEX_CONFIG_SYNC_HELPER_FILENAME
} from '../../../../src/shared/remote-runtime/orcad-distribution/remote-bundle-artifacts.ts'

const home = mkdtempSync(join(tmpdir(), 'wsl-accounts-'))
function run(file, ...args) {
  copyFileSync(join('out/relay/wsl', file), join(home, file))
  execFileSync(process.execPath, [file, ...args], {
    cwd: home,
    env: { HOME: home },
    timeout: 10_000
  })
}

try {
  mkdirSync(join(home, '.claude'))
  const profile = join(home, '.local/share/orca/claude-profiles/test-account/home')
  for (const theme of ['dark', 'light']) {
    writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ theme }))
    run(WSL_CLAUDE_PROFILE_HELPER_FILENAME, home, 'Ubuntu', 'test-account')
    const marker = JSON.parse(readFileSync(join(profile, '../profile.json'), 'utf8'))
    assert.equal(marker.accountId, 'test-account')
    assert.equal(marker.distro, 'Ubuntu')
    assert.equal(JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).theme, theme)
  }

  const system = join(home, '.codex')
  const managed = join(home, 'managed')
  mkdirSync(system)
  mkdirSync(managed)
  writeFileSync(join(system, 'AGENTS.md'), 'Use short answers.')
  run(
    WSL_CODEX_CONFIG_SYNC_HELPER_FILENAME,
    'sync',
    '--system-home',
    system,
    '--runtime-home',
    managed,
    '--protocol',
    '1'
  )
  assert.equal(readFileSync(join(managed, 'AGENTS.md'), 'utf8'), 'Use short answers.')
} finally {
  rmSync(home, { recursive: true, force: true })
}
