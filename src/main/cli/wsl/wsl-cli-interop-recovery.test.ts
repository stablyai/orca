import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { wslInteropRecoveryScript } from './wsl-cli-scripts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function listenAt(path: string): Promise<void> {
  const server: Server = createServer()
  await new Promise<void>((resolve) => server.listen(path, resolve))
  cleanups.push(() => server.close())
}

describe.skipIf(process.platform === 'win32')('WSL CLI interop recovery', () => {
  // #65477: stock Fedora WSL ships no awk; the ancestor walk reads PPid with builtins.
  it.each([
    ['with awk', ''],
    ['without awk', 'awk() { return 127; };']
  ])('finds the nearest ancestor session socket %s', async (_label, shadow) => {
    // Short root: unix socket paths are limited to about 100 bytes.
    const root = mkdtempSync(join(tmpdir(), 'oi-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    const proc = join(root, 'p')
    const run = join(root, 'r')
    mkdirSync(run)
    // Stay above signed pid_t so writing Bash's own status cannot overwrite an ancestor.
    const parentPid = '2147483648'
    const nearestPid = '2147483649'
    const fartherPid = '2147483650'
    for (const [pid, parent] of [
      [parentPid, nearestPid],
      [nearestPid, fartherPid],
      [fartherPid, '1']
    ]) {
      mkdirSync(join(proc, pid), { recursive: true })
      writeFileSync(
        join(proc, pid, 'status'),
        `Name:\tsh\nUmask:\t0022\nPPid:\t${parent}\nTracerPid:\t0\n`
      )
    }
    // The grandparent's session, not the farther one, carries this process's identity.
    await listenAt(join(run, `${nearestPid}_interop`))
    await listenAt(join(run, `${fartherPid}_interop`))
    const script = [
      'set -euo pipefail',
      shadow,
      `mkdir -p "${proc}/$$"; printf 'Name:\\tbash\\nPPid:\\t${parentPid}\\n' > "${proc}/$$/status"`,
      'unset WSL_INTEROP',
      wslInteropRecoveryScript(proc, run),
      'printf %s "${WSL_INTEROP:-none}"'
    ].join('\n')
    expect(execFileSync('bash', ['-c', script], { encoding: 'utf8', timeout: 5_000 })).toBe(
      `${run}/${nearestPid}_interop`
    )
  })
})
