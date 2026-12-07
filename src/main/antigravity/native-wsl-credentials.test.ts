import { execFileSync, spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { writeAntigravitySelectionCredential } from './native-account-selection-commit'
import type { StoredAntigravityAccount } from './native-account-store'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT } from './native-file-credential-stage'
import { createAntigravityWslCredentialBackend } from './native-wsl-credentials'

const credential = (token: string) =>
  JSON.stringify({
    auth_method: 'oauth-personal',
    token: { access_token: `access-${token}`, refresh_token: `refresh-${token}` }
  })

const account = (id: string, token: string): StoredAntigravityAccount => ({
  id,
  email: `${id}@example.com`,
  subject: null,
  authMethod: 'oauth-personal',
  createdAt: 0,
  updatedAt: 0,
  credentials: credential(token)
})

function runGuestSh(env: NodeJS.ProcessEnv) {
  return (spec: { script?: string; args?: readonly string[]; input?: string }) =>
    new Promise<{ code: number | null; stdout: string; timedOut: boolean }>((resolve, reject) => {
      if (spec.script === undefined) {
        reject(new Error('expected a script'))
        return
      }
      const child = spawn('sh', ['-c', spec.script, '--', ...(spec.args ?? [])], {
        env,
        stdio: ['pipe', 'pipe', 'ignore']
      })
      let stdout = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk
      })
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, timedOut: false }))
      child.stdin.end(spec.input ?? '')
    })
}

const whichBin = (name: string) =>
  execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim()

describe.runIf(process.platform === 'linux')('WSL guest script concurrency and safety', () => {
  async function withGuestHome(
    liveBefore: string | null,
    shims: Record<string, string>,
    fn: (ctx: {
      credentialDir: string
      stageDir: string
      live: string
      backend: ReturnType<typeof createAntigravityWslCredentialBackend>
    }) => Promise<void>
  ) {
    const home = await mkdtemp(join(tmpdir(), 'orca-wsl-agy-'))
    try {
      const credentialDir = join(home, '.gemini', 'antigravity-cli')
      const stageDir = join(credentialDir, '.orca-wsl-switch')
      const live = join(credentialDir, 'antigravity-oauth-token')
      const shimDir = join(home, 'bin')
      await mkdir(credentialDir, { recursive: true })
      await mkdir(shimDir)
      if (liveBefore !== null) {
        await writeFile(live, liveBefore, { mode: 0o600 })
      }
      await Promise.all(
        Object.entries(shims).map(([name, body]) =>
          writeFile(join(shimDir, name), body, { mode: 0o755 })
        )
      )
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
        ORCA_TEST_LIVE: live,
        ORCA_TEST_MARKER: join(home, 'fired'),
        ORCA_TEST_REAL_CAT: whichBin('cat'),
        ORCA_TEST_REAL_MV: whichBin('mv')
      }
      const backend = createAntigravityWslCredentialBackend('Ubuntu', {
        runningState: () => Promise.resolve('running'),
        run: runGuestSh(env)
      })
      await fn({ credentialDir, stageDir, live, backend })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }

  it('preserves a login written by agy after the initial hash check', async () => {
    const initial = credential('old')
    const newer = credential('newer')
    const selected = credential('selected')
    const catShim = `#!/bin/sh
if [ ! -e "$ORCA_TEST_MARKER" ]; then
  : > "$ORCA_TEST_MARKER"
  umask 077
  printf '%s' '${newer}' > "$ORCA_TEST_LIVE"
fi
exec "$ORCA_TEST_REAL_CAT" "$@"
`
    await withGuestHome(initial, { cat: catShim }, async ({ stageDir, live, backend }) => {
      const error = await backend.write(selected, initial).catch((caught: unknown) => caught)
      expect(error).toEqual(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
      expect(error).not.toHaveProperty('published')
      expect(await readFile(live, 'utf8')).toBe(newer)
      expect(await readdir(stageDir)).toEqual(['lock'])
    })
  })

  it('preserves a login created by agy after displacement without leaving an active backup', async () => {
    const initial = credential('old')
    const newer = credential('newer')
    const selected = credential('selected')
    // Only inject after displacing the live token into the stage file (never after final mv).
    const mvShim = `#!/bin/sh
"$ORCA_TEST_REAL_MV" "$@"
status=$?
case "$*" in
  *active.displaced*)
    if [ "$status" -eq 0 ] && [ ! -e "$ORCA_TEST_MARKER" ]; then
      : > "$ORCA_TEST_MARKER"
      umask 077
      printf '%s' '${newer}' > "$ORCA_TEST_LIVE"
    fi
    ;;
esac
exit "$status"
`
    await withGuestHome(initial, { mv: mvShim }, async ({ stageDir, live, backend }) => {
      const error = await backend.write(selected, initial).catch((caught: unknown) => caught)
      expect(error).toEqual(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
      expect(error).not.toHaveProperty('published')
      expect(await readFile(live, 'utf8')).toBe(newer)
      expect(await readdir(stageDir)).toEqual(['lock'])
    })
  })

  it('refuses to overwrite a login created while initially absent', async () => {
    const selected = credential('selected')
    const newer = credential('newer')
    const catRace = `#!/bin/sh
if [ ! -e "$ORCA_TEST_MARKER" ]; then
  : > "$ORCA_TEST_MARKER"
  umask 077
  printf '%s' '${newer}' > "$ORCA_TEST_LIVE"
fi
exec "$ORCA_TEST_REAL_CAT" "$@"
`
    await withGuestHome(null, { cat: catRace }, async ({ stageDir, live, backend }) => {
      const error = await backend.write(selected, null).catch((caught: unknown) => caught)
      expect(error).toEqual(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
      expect(error).not.toHaveProperty('published')
      expect(await readFile(live, 'utf8')).toBe(newer)
      expect(await readdir(stageDir)).toEqual(['lock'])
    })
  })

  it('refuses to link into a symlinked directory when initially absent', async () => {
    const selected = credential('selected')
    const targetDir = await mkdtemp(join(tmpdir(), 'orca-wsl-symtarget-'))
    try {
      const catSymlink = `#!/bin/sh
if [ ! -e "$ORCA_TEST_MARKER" ]; then
  : > "$ORCA_TEST_MARKER"
  ln -s '${targetDir}' "$ORCA_TEST_LIVE"
fi
exec "$ORCA_TEST_REAL_CAT" "$@"
`
      await withGuestHome(null, { cat: catSymlink }, async ({ backend }) => {
        const error = await backend.write(selected, null).catch((caught: unknown) => caught)
        expect(error).toEqual(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
        expect(error).not.toHaveProperty('published')
        expect(await readdir(targetDir)).toEqual([])
      })
    } finally {
      await rm(targetDir, { recursive: true, force: true })
    }
  })

  it('reports unmarked write errors when hard links or flock are unavailable', async () => {
    const initial = credential('old')
    const selected = credential('selected')
    await withGuestHome(null, { ln: '#!/bin/sh\nexit 1\n' }, async ({ stageDir, backend }) => {
      const error = await backend.write(selected, null).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(Error)
      if (!(error instanceof Error)) {
        throw new Error('expected Error instance')
      }
      expect(error.message).not.toBe(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      expect(error).not.toHaveProperty('published')
      expect(await readdir(stageDir)).toEqual(['lock'])
    })

    await withGuestHome(initial, { flock: '#!/bin/sh\nexit 1\n' }, async ({ live, backend }) => {
      const error = await backend.write(selected, initial).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(Error)
      if (!(error instanceof Error)) {
        throw new Error('expected Error instance')
      }
      expect(error.message).not.toBe(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      expect(error).not.toHaveProperty('published')
      expect(await readFile(live, 'utf8')).toBe(initial)
    })
  })

  it('restores a symlink swapped before displacement without dereferencing it', async () => {
    const initial = credential('old')
    const selected = credential('selected')
    const decoyDir = await mkdtemp(join(tmpdir(), 'orca-wsl-decoy-'))
    try {
      const decoy = join(decoyDir, 'decoy')
      await writeFile(decoy, initial, { mode: 0o600 })
      const catSwapSymlink = `#!/bin/sh
if [ ! -e "$ORCA_TEST_MARKER" ]; then
  : > "$ORCA_TEST_MARKER"
  rm -f -- "$ORCA_TEST_LIVE"
  ln -s '${decoy}' "$ORCA_TEST_LIVE"
fi
exec "$ORCA_TEST_REAL_CAT" "$@"
`
      await withGuestHome(initial, { cat: catSwapSymlink }, async ({ live, backend }) => {
        const error = await backend.write(selected, initial).catch((caught: unknown) => caught)
        expect(error).toEqual(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
        expect(error).not.toHaveProperty('published')
        expect((await lstat(live)).isSymbolicLink()).toBe(true)
        expect(await readFile(decoy, 'utf8')).toBe(initial)
      })
    } finally {
      await rm(decoyDir, { recursive: true, force: true })
    }
  })

  it('heals pre-publish crashes and never resurrects a displaced login after post-publish logout', async () => {
    const initial = credential('old')
    const selected = credential('selected')
    const sigtermAfterMv = `#!/bin/sh
"$ORCA_TEST_REAL_MV" "$@"
status=$?
case "$*" in
  *active.displaced*)
    kill -TERM "$PPID"
    ;;
esac
exit "$status"
`
    await withGuestHome(initial, { mv: sigtermAfterMv }, async ({ live, backend }) => {
      const error = await backend.write(selected, initial).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(Error)
      expect(error).not.toHaveProperty('published')
      expect(await readFile(live, 'utf8')).toBe(initial)
    })

    // Pre-publish SIGKILL (active.tmp + active.displaced, live absent): read restores old login.
    await withGuestHome(null, {}, async ({ stageDir, live, backend }) => {
      await mkdir(stageDir, { mode: 0o700 })
      await writeFile(join(stageDir, 'lock'), '', { mode: 0o600 })
      await writeFile(join(stageDir, 'active.tmp'), selected, { mode: 0o600 })
      await writeFile(join(stageDir, 'active.displaced'), initial, { mode: 0o600 })

      expect((await backend.read())?.contents).toBe(initial)
      expect(await readFile(live, 'utf8')).toBe(initial)
      expect(await readdir(stageDir)).toEqual(['lock'])
    })

    // Failed pre-publish restoration while live remains absent must retain both stage files and error.
    await withGuestHome(null, { ln: '#!/bin/sh\nexit 1\n' }, async ({ stageDir, backend }) => {
      await mkdir(stageDir, { mode: 0o700 })
      await writeFile(join(stageDir, 'lock'), '', { mode: 0o600 })
      await writeFile(join(stageDir, 'active.tmp'), selected, { mode: 0o600 })
      await writeFile(join(stageDir, 'active.displaced'), initial, { mode: 0o600 })

      await expect(backend.read()).rejects.toThrow(/could not be read safely/)
      const writeErr = await backend.write(selected, null).catch((caught: unknown) => caught)
      expect(writeErr).toBeInstanceOf(Error)
      expect(writeErr).not.toHaveProperty('published')
      expect((await readdir(stageDir)).sort()).toEqual(['active.displaced', 'active.tmp', 'lock'])
    })

    // Post-publish SIGKILL (active.tmp already removed, active.displaced left) + logout before any read:
    // neither read nor write may resurrect the old displaced credential.
    await withGuestHome(null, {}, async ({ stageDir, backend }) => {
      await mkdir(stageDir, { mode: 0o700 })
      await writeFile(join(stageDir, 'lock'), '', { mode: 0o600 })
      await writeFile(join(stageDir, 'active.displaced'), initial, { mode: 0o600 })

      expect(await backend.read()).toBeNull()
    })

    await withGuestHome(null, {}, async ({ stageDir, live, backend }) => {
      await mkdir(stageDir, { mode: 0o700 })
      await writeFile(join(stageDir, 'lock'), '', { mode: 0o600 })
      await writeFile(join(stageDir, 'active.displaced'), initial, { mode: 0o600 })

      await backend.write(selected, null)
      expect(await readFile(live, 'utf8')).toBe(selected)
    })
  })
})

describe('WSL published error classification', () => {
  it('marks post-write readback error as published and invokes the account-change callback', async () => {
    const selected = account('work', 'next')
    let checks = 0
    const backend = createAntigravityWslCredentialBackend('Ubuntu', {
      runningState: () => Promise.resolve(++checks === 1 ? 'running' : 'stopped'),
      run: () => Promise.resolve({ code: 0, stdout: 'publishing\n', timedOut: false })
    })
    const wrote = vi.fn()

    const error = await writeAntigravitySelectionCredential(backend, selected, null, wrote).catch(
      (caught: unknown) => caught
    )

    expect(error).toMatchObject({ published: true })
    expect(wrote).toHaveBeenCalledOnce()
  })

  it('marks readback mismatch as published and invokes the account-change callback', async () => {
    const selected = account('work', 'next')
    const backend = createAntigravityWslCredentialBackend('Ubuntu', {
      runningState: () => Promise.resolve('running'),
      run: (spec) =>
        Promise.resolve(
          spec.input !== undefined
            ? { code: 0, stdout: 'publishing\n', timedOut: false }
            : {
                code: 0,
                stdout: `present:${Buffer.from(credential('other'), 'utf8').toString('base64')}`,
                timedOut: false
              }
        )
    })
    const wrote = vi.fn()

    const error = await writeAntigravitySelectionCredential(backend, selected, null, wrote).catch(
      (caught: unknown) => caught
    )

    expect(error).toMatchObject({ message: ANTIGRAVITY_CREDENTIAL_CONFLICT, published: true })
    expect(wrote).toHaveBeenCalledOnce()
  })

  it('marks ambiguous or post-publish guest failures as published', async () => {
    const selected = account('work', 'next')
    const cases = [
      { code: 4, stdout: 'publishing\n', timedOut: false },
      { code: 143, stdout: 'publishing\n', timedOut: false },
      { code: null, stdout: '', timedOut: true },
      { code: null, stdout: '', timedOut: false }
    ]
    await Promise.all(
      cases.map(async (result) => {
        const backend = createAntigravityWslCredentialBackend('Ubuntu', {
          runningState: () => Promise.resolve('running'),
          run: () => Promise.resolve(result)
        })
        const wrote = vi.fn()
        const error = await writeAntigravitySelectionCredential(
          backend,
          selected,
          null,
          wrote
        ).catch((caught: unknown) => caught)
        expect(error).toMatchObject({ published: true })
        expect(wrote).toHaveBeenCalledOnce()
      })
    )
  })

  it('keeps definite pre-publish failures unmarked and skips the account-change callback', async () => {
    const selected = account('work', 'next')
    const cases = [
      { code: 3, stdout: '', timedOut: false },
      { code: 3, stdout: 'publishing\n', timedOut: false },
      { code: 5, stdout: 'publishing\n', timedOut: false },
      { code: 1, stdout: '', timedOut: false },
      { code: 143, stdout: '', timedOut: false },
      // wsl.exe host launch failure (0xffffffff) must never be misclassified as published.
      { code: 0xffffffff, stdout: '', timedOut: false }
    ]
    await Promise.all(
      cases.map(async (result) => {
        const backend = createAntigravityWslCredentialBackend('Ubuntu', {
          runningState: () => Promise.resolve('running'),
          run: () => Promise.resolve(result)
        })
        const wrote = vi.fn()
        const error = await writeAntigravitySelectionCredential(
          backend,
          selected,
          null,
          wrote
        ).catch((caught: unknown) => caught)
        expect(error).toBeInstanceOf(Error)
        expect(error).not.toHaveProperty('published')
        expect(wrote).not.toHaveBeenCalled()
      })
    )
  })
})
