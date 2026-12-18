import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'

// Codex's read-only Seatbelt profile denies writes outside a few devices (#72498).
const DENY_WRITES_PROFILE =
  '(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null"))'

function runLauncherWithoutWrites(minimumSystemVersion) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'topo-darwin-cli-')))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const contents = join(home, 'Topo.app', 'Contents')
  const launcher = join(contents, 'Resources', 'bin', 'topo')
  const electron = join(contents, 'MacOS', 'Topo')
  const agentsContents = join(contents, 'Helpers', 'Topo Agents.app', 'Contents')
  const agents = join(agentsContents, 'MacOS', 'Topo Agents')
  for (const file of [launcher, electron, agents]) {
    mkdirSync(dirname(file), { recursive: true })
  }
  copyFileSync('resources/darwin/bin/topo', launcher)
  writeFileSync(electron, '#!/bin/sh\necho electron\n', { mode: 0o755 })
  writeFileSync(agents, '#!/bin/sh\necho agents\n', { mode: 0o755 })
  writeFileSync(
    join(agentsContents, 'Info.plist'),
    `<plist><dict>\n<key>LSMinimumSystemVersion</key>\n<string>${minimumSystemVersion}</string>\n</dict></plist>\n`
  )
  // /bin/bash is the 3.2 build that backs here-strings with temp files; newer bash uses pipes.
  return spawnSync('sandbox-exec', ['-p', DENY_WRITES_PROFILE, '/bin/bash', launcher, 'status'], {
    env: { HOME: home, PATH: process.env.PATH, TOPO_DISABLE_BUN_AOT_RUNTIME: '1' },
    encoding: 'utf8'
  })
}

describe.skipIf(process.platform !== 'darwin')(
  'darwin CLI launcher without temp-file writes',
  () => {
    it('runs the packaged Node helper when macOS meets its minimum', () => {
      const { stdout, stderr, status } = runLauncherWithoutWrites('10.0')
      expect(stderr).toBe('')
      expect(status).toBe(0)
      expect(stdout.trim()).toBe('agents')
    })

    it('falls back to Electron when the helper needs a newer macOS', () => {
      const { stdout, stderr, status } = runLauncherWithoutWrites('999.0')
      expect(stderr).toBe('')
      expect(status).toBe(0)
      expect(stdout.trim()).toBe('electron')
    })
  }
)
