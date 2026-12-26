import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RECOVER_DESTINATION_AUTH_COMMAND } from './legacy-wsl-runtime-auth-drain-shell-commands'
import { FINALIZE_ABSENT_AUTH_SCRIPT } from './legacy-wsl-runtime-auth-finalize-script'

// Existence tests of a path in $BLIND answer as they do when its stat fails.
const FAILED_STAT = `[() {
  if test "$1" = '!'; then
    case "$2$BLIND" in -[eL]*"|$3|"*) return 0 ;; esac
  else
    case "$1$BLIND" in -[eL]*"|$2|"*) return 1 ;; esac
  fi
  builtin [ "$@"
}
export -f [
`

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-auth-drain-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function runWithFailedStats(script: string, args: string[], blind: string[], env = {}): void {
  const { error } = spawnSync('bash', ['-c', `${FAILED_STAT}${script}`, 'bash', ...args], {
    env: { ...process.env, ...env, BLIND: `|${blind.join('|')}|` }
  })
  expect(error).toBeUndefined()
}

describe.skipIf(process.platform === 'win32')('Codex sign-in clean-up with failed stats', () => {
  it('leaves the active account signed in when its files cannot be checked', () => {
    const [retired, active, marker] = ['retired', 'active', 'marker'].map((n) => join(root, n))
    mkdirSync(active)
    const activeAuth = join(active, 'auth.json')
    writeFileSync(activeAuth, 'active login')
    writeFileSync(`${marker}.orca-drain-source`, 'old login')

    runWithFailedStats(
      FINALIZE_ABSENT_AUTH_SCRIPT,
      [retired, active, marker],
      [retired, activeAuth]
    )

    expect(readFileSync(activeAuth, 'utf8')).toBe('active login')
    expect(readFileSync(`${marker}.orca-drain-source`, 'utf8')).toBe('old login')
  })

  it("keeps a destination's newer login and the saved copy when it cannot be checked", () => {
    const [target, saved, savedPath] = ['auth.json', 'saved', 'path'].map((n) => join(root, n))
    writeFileSync(target, 'newer login')
    writeFileSync(saved, 'saved login')
    writeFileSync(savedPath, `${target}\0`)

    runWithFailedStats(RECOVER_DESTINATION_AUTH_COMMAND, [], [target], {
      destination_recovery_path: savedPath,
      destination_recovery_auth: saved
    })

    expect(readFileSync(target, 'utf8')).toBe('newer login')
    expect(readFileSync(saved, 'utf8')).toBe('saved login')
    expect(readFileSync(savedPath, 'utf8')).toBe(`${target}\0`)
  })
})
