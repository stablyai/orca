import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { credential } from '../accounts/native-account-test-fixtures'
import { createAntigravityWslCredentialBackend } from './native-wsl-credentials'

const AGY_LOGIN = 'login agy wrote during the switch'
const OLD = credential('a', 1)
const NEW = credential('b', 1)
// Shim helpers: `once` fires a stand-in action a single time; `agy` writes agy's login.
const SHIM_PRELUDE = `once() { [ ! -e "$ORCA_TEST_MARKER" ] && : > "$ORCA_TEST_MARKER"; }
agy() { umask 077; printf '%s' '${AGY_LOGIN}' > "$ORCA_TEST_LIVE"; }`

const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

/** A fake guest HOME whose commands can be wrapped by shims, run the way wsl.exe runs scripts. */
async function guestHome(liveBefore: string | null, shims: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'orca-wsl-credentials-'))
  homes.push(home)
  const dir = join(home, '.gemini', 'antigravity-cli')
  const live = join(dir, 'antigravity-oauth-token')
  const shimDir = join(home, 'bin')
  await mkdir(dir, { recursive: true })
  await mkdir(shimDir)
  if (liveBefore !== null) {
    await writeFile(live, liveBefore, { mode: 0o600 })
  }
  for (const [name, body] of Object.entries(shims)) {
    const script = `#!/bin/sh\n${SHIM_PRELUDE}\nreal=$(PATH="$ORCA_TEST_PATH" command -v ${name})\n${body}\n`
    await writeFile(join(shimDir, name), script, { mode: 0o755 })
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    AGY_UNIFIED_LOGIN: '1',
    PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
    ORCA_TEST_PATH: process.env.PATH,
    ORCA_TEST_LIVE: live,
    ORCA_TEST_MARKER: join(home, 'fired')
  }
  let stdin: string | undefined
  const backend = createAntigravityWslCredentialBackend('Ubuntu', {
    runningState: async () => 'running',
    // `sh -c <script> -- <args>` with input on stdin, as wsl.exe runs guest scripts.
    run: (spec) =>
      new Promise((resolve, reject) => {
        const child = spawn('sh', ['-c', spec.script ?? '', '--', ...(spec.args ?? [])], {
          env,
          stdio: ['pipe', 'pipe', 'ignore']
        })
        let stdout = ''
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          stdout += chunk
        })
        // A rejected target can exit before reading stdin. Use its exit code like the WSL channel.
        child.stdin.on('error', (error: NodeJS.ErrnoException) => {
          if (error.code !== 'EPIPE') {
            reject(error)
          }
        })
        child.on('error', reject)
        child.on('close', (code) => resolve({ code, stdout, timedOut: false }))
        child.stdin.end(stdin ?? spec.input ?? '')
      })
  })
  return {
    backend,
    live,
    dir,
    files: () => readdir(dir),
    cutStdin: () => {
      stdin = ''
    }
  }
}

// Why: the guest script needs sh and GNU coreutils, as in the WSL guest; Linux CI runs it.
describe.skipIf(process.platform !== 'linux')('antigravity WSL credential write', () => {
  it.each([
    { when: 'before the move aside', shim: 'mktemp', liveBefore: OLD },
    { when: 'after the move aside', shim: 'mv', liveBefore: OLD },
    { when: 'when no login existed', shim: 'mktemp', liveBefore: null }
  ])('keeps a login agy writes $when', async ({ shim, liveBefore }) => {
    const before = shim === 'mv' ? '' : 'once && agy'
    const after = shim === 'mv' ? 'once && agy' : ''
    const guest = await guestHome(liveBefore, {
      [shim]: `${before}\n"$real" "$@" || exit\n${after}\nexit 0`
    })

    await expect(guest.backend.write(NEW, liveBefore)).rejects.toThrow(/changed during selection/)
    expect(await readFile(guest.live, 'utf8')).toBe(AGY_LOGIN)
    expect(await guest.files()).toEqual(['antigravity-oauth-token'])
  })

  it('never publishes a login cut off on stdin', async () => {
    const guest = await guestHome(OLD)
    guest.cutStdin()

    await expect(guest.backend.write(NEW, OLD)).rejects.toThrow(/could not update/)
    expect(await readFile(guest.live, 'utf8')).toBe(OLD)
    expect(await guest.files()).toEqual(['antigravity-oauth-token'])
  })

  it.each(['read', 'write'] as const)(
    'puts back a login moved aside by a killed switch on the next %s',
    async (next) => {
      // The guest dies between moving the live login aside and linking the new one.
      const guest = await guestHome(OLD, {
        mv: `"$real" "$@" || exit\n[ "$3" != "$ORCA_TEST_LIVE" ] || ! once || kill -9 $PPID`
      })
      await expect(guest.backend.write(NEW, OLD)).rejects.toMatchObject({ published: true })

      if (next === 'read') {
        expect((await guest.backend.read())?.contents).toBe(OLD)
      } else {
        await guest.backend.write(NEW, OLD)
        expect(await readFile(guest.live, 'utf8')).toBe(NEW)
      }
      // Why only the aside copy: the killed run's fresh temp file is left for a later cleanup.
      expect((await guest.files()).filter((name) => name.includes('displaced'))).toEqual([])
    }
  )

  it('rejects a cross-slot switch when agy rewrites the active source during staging', async () => {
    const unified = JSON.stringify({ ...JSON.parse(NEW), unified: true })
    const guest = await guestHome(OLD, {
      ln: `"$real" "$@" || exit\nonce && agy\nexit 0`
    })

    const error = await guest.backend.write(unified, OLD).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ message: expect.stringMatching(/changed during selection/) })
    expect(error).not.toMatchObject({ published: true })
    expect(await readFile(guest.live, 'utf8')).toBe(AGY_LOGIN)
    expect(await guest.files()).not.toContain('antigravity-oauth-token-unified-session')
  })

  it('never brings back the old login after publishing', async () => {
    // agy signs out right after the publish, before the switch cleans up its aside copy.
    const guest = await guestHome(OLD, {
      rm: `! ls "\${ORCA_TEST_LIVE%/*}"/.*.displaced.* >/dev/null 2>&1 || ! [ -e "$ORCA_TEST_LIVE" ] || ! once || "$real" -f -- "$ORCA_TEST_LIVE"\nexec "$real" "$@"`
    })

    await expect(guest.backend.write(NEW, OLD)).rejects.toMatchObject({ published: true })
    expect(await guest.files()).toEqual([])
  })
})
