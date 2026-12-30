import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  OPENCODE_WSL_TEXT_TASK_FILENAME,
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

/** The task ends when its stdin does, so the request goes over a pipe that stays open. */
async function startTextTask(openCode) {
  const child = spawn(process.execPath, [OPENCODE_WSL_TEXT_TASK_FILENAME], {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH, SHELL: '/bin/sh' },
    stdio: ['pipe', 'ignore', 'inherit'],
    timeout: 20_000
  })
  const request = {
    nonce: '0'.repeat(32),
    binary: openCode,
    prefixArgs: [],
    prompt: 'hi',
    runArgs: ['--model', 'test/test'],
    timeoutMs: 10_000
  }
  child.stdin.write(`${JSON.stringify(request)}\n`)
  await once(child, 'exit')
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

  // Inside a distro there is no app to ask for paths; this task once failed before it started OpenCode.
  const calls = join(home, 'opencode-calls')
  const openCode = join(home, 'opencode')
  writeFileSync(
    openCode,
    `#!/bin/sh\necho "$1" >> '${calls}'\n[ "$1" = --version ] && echo 'opencode v2.6.6'\nexit 0\n`,
    { mode: 0o755 }
  )
  copyFileSync(
    join('out/relay/wsl', OPENCODE_WSL_TEXT_TASK_FILENAME),
    join(home, OPENCODE_WSL_TEXT_TASK_FILENAME)
  )
  await startTextTask(openCode)
  assert.equal(readFileSync(calls, 'utf8'), '--version\nserve\n')
} finally {
  rmSync(home, { recursive: true, force: true })
}
