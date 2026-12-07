import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')

function extractWaitForOldProcessScript(): string {
  const patch = readFileSync(
    resolve(REPO_ROOT, 'config/patches/electron-updater@6.8.12.patch'),
    'utf8'
  )
  const match = patch.match(
    /\+ {12}const waitForOldProcess = \[\n([\s\S]*?)\n\+ {12}\]\.join\("\\n"\);/
  )
  if (!match) {
    throw new Error('Could not locate waitForOldProcess in electron-updater patch')
  }
  return match[1]
    .split('\n')
    .map((line) => {
      const literal = line.replace(/^\+\s*/, '').replace(/,\s*$/, '')
      return literal.startsWith("'") ? literal.slice(1, -1) : JSON.parse(literal)
    })
    .join('\n')
}

describe('Linux AppImage relaunch helper patch', () => {
  it('passes POSIX sh syntax check and relaunches instead of exiting 1 on missing /proc/self/stat', () => {
    const script = extractWaitForOldProcessScript()
    execFileSync('/bin/sh', ['-n', '-c', script], { encoding: 'utf8' })
    expect(script).not.toContain('exit 1')
    expect(script).toContain('sleep 1')

    // On macOS (or procfs-less containers), /proc/self/stat is absent; the helper must still exec "$@".
    const output = execFileSync(
      '/bin/sh',
      ['-c', script, 'orca-appimage-update', String(process.pid), '/bin/echo', 'relaunched'],
      { encoding: 'utf8' }
    )
    expect(output.trim()).toBe('relaunched')
  })
})

describe('Linux after-install.sh packaging script', () => {
  it('passes bash syntax check and guards chrome-sandbox and orca-ide shim under symlink check', () => {
    const scriptPath = resolve(REPO_ROOT, 'resources/linux/packaging/after-install.sh')
    execFileSync('bash', ['-n', scriptPath], { encoding: 'utf8' })

    const content = readFileSync(scriptPath, 'utf8')
    const guardStart = content.indexOf('if [ -d "$dir" ] && [ ! -L "$dir" ]; then')
    const guardEnd = content.lastIndexOf('\n  fi\ndone')
    expect(guardStart).toBeGreaterThan(-1)
    expect(guardEnd).toBeGreaterThan(guardStart)

    const guardedBody = content.slice(guardStart, guardEnd)
    expect(guardedBody).toContain('chmod 4755 "$sandbox"')
    expect(guardedBody).toContain('[ -d "$dir/resources" ] && [ ! -L "$dir/resources" ]')
    expect(guardedBody).toContain('[ -d "$dir/resources/bin" ] && [ ! -L "$dir/resources/bin" ]')
    expect(guardedBody).toContain('[ -f "$shim" ] && [ ! -L "$shim" ] && [ -x "$shim" ]')
  })
})
