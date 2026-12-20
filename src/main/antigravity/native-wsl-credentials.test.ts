import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeAntigravitySelectionCredential } from './native-account-selection-commit'
import type { StoredAntigravityAccount } from './native-account-store'
import { credential } from './native-account-test-fixtures'
import {
  createAntigravityWslCredentialBackend,
  createReadOnlyAntigravityWslCredentialBackend
} from './native-wsl-credentials'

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
  let lastLoginPath: string | undefined
  const runGuest: Parameters<typeof createAntigravityWslCredentialBackend>[1] = {
    runningState: async () => 'running',
    // `sh -c <script> -- <args>` with input on stdin, as wsl.exe runs guest scripts.
    run: (spec) =>
      new Promise((resolve, reject) => {
        lastLoginPath = spec.loginPath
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
        child.on('close', (code) =>
          resolve({ code, stdout, timedOut: false, environmentResolved: true })
        )
        child.stdin.end(stdin ?? spec.input ?? '')
      })
  }
  const backend = createAntigravityWslCredentialBackend('Ubuntu', runGuest)
  const readOnlyBackend = createReadOnlyAntigravityWslCredentialBackend('Ubuntu', runGuest)
  return {
    backend,
    readOnlyBackend,
    lastLoginPath: () => lastLoginPath,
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

  it('drops temp and link copies a killed switch left behind', async () => {
    const guest = await guestHome(OLD)
    const stale = ['.antigravity-oauth-token.AbC123', '.antigravity-oauth-token.AbC123.link']
    for (const name of stale) {
      await writeFile(join(guest.dir, name), NEW, { mode: 0o600 })
      await utimes(join(guest.dir, name), new Date(0), new Date(0))
    }

    expect((await guest.backend.read())?.contents).toBe(OLD)
    expect(await guest.files()).toEqual(['antigravity-oauth-token'])
  })

  it('reports a switch stopped right after the link as published', async () => {
    const guest = await guestHome(OLD, {
      ln: `"$real" "$@" || exit\nfor a; do last=$a; done\n[ "$last" != "$ORCA_TEST_LIVE" ] || ! once || kill -TERM $PPID`
    })

    await expect(guest.backend.write(NEW, OLD)).rejects.toMatchObject({ published: true })
    expect(await readFile(guest.live, 'utf8')).toBe(NEW)
    expect(await guest.files()).toEqual(['antigravity-oauth-token'])
  })

  it('moves a unified login into its own slot and publishes it by the session flag', async () => {
    const guest = await guestHome(OLD)
    const unified = JSON.stringify({ ...JSON.parse(NEW), unified: true })

    await expect(guest.backend.write(unified, NEW)).rejects.toThrow(/changed during selection/)
    expect(await guest.files()).toEqual(['antigravity-oauth-token'])

    // A directory in the target slot's place never takes the login nor gets the flag.
    const slotDir = join(guest.dir, 'antigravity-oauth-token-unified')
    await mkdir(slotDir)
    await expect(guest.backend.write(unified, OLD)).rejects.toThrow(/could not update/)
    expect(await readdir(slotDir)).toEqual([])
    expect((await guest.files()).sort()).toEqual([
      'antigravity-oauth-token',
      'antigravity-oauth-token-unified'
    ])
    expect((await guest.backend.read())?.contents).toBe(OLD)
    await rm(slotDir, { recursive: true })

    // A symlink in the target slot's place is rejected before staging and never overwritten.
    await symlink(guest.live, slotDir)
    await expect(guest.backend.write(unified, OLD)).rejects.toThrow(/could not update/)
    expect((await guest.backend.read())?.contents).toBe(OLD)
    await rm(slotDir)

    await guest.backend.write(unified, OLD)
    expect((await guest.files()).sort()).toEqual([
      'antigravity-oauth-token',
      'antigravity-oauth-token-unified',
      'antigravity-oauth-token-unified-session'
    ])
    expect(await readFile(guest.live, 'utf8')).toBe(OLD)
    expect((await guest.backend.read())?.contents).toBe(unified)

    await guest.backend.write(NEW, unified)
    expect((await guest.files()).sort()).toEqual([
      'antigravity-oauth-token',
      'antigravity-oauth-token-unified'
    ])
    expect((await guest.backend.read())?.contents).toBe(NEW)
  })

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

  it('read-only WSL backend observes guest login without healing displaced/stale files or writing', async () => {
    const guest = await guestHome(OLD)
    const displaced = '.antigravity-oauth-token.displaced.1'
    const stale = '.antigravity-oauth-token.AbC123'
    await writeFile(join(guest.dir, displaced), NEW, { mode: 0o600 })
    await writeFile(join(guest.dir, stale), NEW, { mode: 0o600 })
    await utimes(join(guest.dir, stale), new Date(0), new Date(0))

    expect((await guest.readOnlyBackend.read())?.contents).toBe(OLD)
    expect(guest.lastLoginPath()).toBe('preferred')
    expect((await guest.readOnlyBackend.readForUsage?.())?.contents).toBe(OLD)
    await expect(guest.readOnlyBackend.write(NEW, OLD)).rejects.toThrow(/unavailable/)
    expect((await guest.files()).sort()).toEqual([stale, displaced, 'antigravity-oauth-token'])

    const unresolved = createReadOnlyAntigravityWslCredentialBackend('Ubuntu', {
      runningState: async () => 'running',
      run: async () => ({
        code: 0,
        stdout: `present:${Buffer.from(OLD).toString('base64')}`,
        timedOut: false,
        environmentResolved: false
      })
    })
    expect(await unresolved.read()).toBeNull()
  })
})

const selected: StoredAntigravityAccount = {
  id: 'work',
  email: 'work@example.com',
  subject: null,
  authMethod: 'oauth-personal',
  createdAt: 0,
  updatedAt: 0,
  credentials: JSON.stringify({
    auth_method: 'oauth-personal',
    token: { access_token: 'access-token', refresh_token: 'refresh-token' }
  })
}

it.each([
  {
    when: 'the readback fails after the guest replaced the credential',
    result: { code: 0, stdout: '', timedOut: false },
    // The distro is running for the guest write and has stopped by the readback.
    stopsAfterWrite: true
  },
  {
    when: 'the guest shell is killed',
    result: { code: 137, stdout: '', timedOut: false },
    stopsAfterWrite: false
  },
  {
    when: 'the guest write is cut off by the timeout',
    result: { code: null, stdout: '', timedOut: true },
    stopsAfterWrite: false
  }
])('publishes a WSL switch when $when', async ({ result, stopsAfterWrite }) => {
  let checks = 0
  const backend = createAntigravityWslCredentialBackend('Ubuntu', {
    runningState: async () => (stopsAfterWrite && ++checks > 1 ? 'stopped' : 'running'),
    run: async () => result
  })
  const wrote = vi.fn()

  const error = await writeAntigravitySelectionCredential(backend, selected, null, wrote).catch(
    (caught: unknown) => caught
  )

  expect(error).toMatchObject({ published: true })
  expect(wrote).toHaveBeenCalledOnce()
})

it('isolated Windows-to-WSL factory and usage recorder stay read-only and bypass corrupt legacy vaults', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'orca-wsl-iso-host-'))
  homes.push(userData)
  const vaultDir = join(userData, 'antigravity-accounts', 'wsl-ubuntu')
  await mkdir(vaultDir, { recursive: true })
  const corruptVault = join(vaultDir, 'vault')
  await writeFile(corruptVault, 'not-a-valid-vault', { mode: 0o600 })

  let activeCred = OLD
  let defaultDistro: string | symbol = 'Ubuntu'
  const wslCalls: string[] = []
  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  vi.resetModules()
  vi.doMock('../../shared/shell/launch/agents/agy-shell-function', () => ({
    agyProfileRoutingEnabled: () => true
  }))
  vi.doMock('../../shared/app-lifecycle/app-environment', () => ({
    getAppEnvironment: () => ({ getPath: () => userData })
  }))
  vi.doMock('../wsl/discovery/wsl-default-distro', () => ({
    UNRESOLVED_WSL_DEFAULT: Symbol.for('u'),
    resolveWslDefaultDistro: async () => defaultDistro
  }))
  vi.doMock('../wsl/discovery/wsl-background-distro-gate', () => ({
    readWslDistroRunningState: async () => 'running'
  }))
  vi.doMock('../wsl/execution/wsl-runner', () => ({
    runWslProcess: async (s: { script?: string; loginPath?: string }) => {
      wslCalls.push(`${s.loginPath}:${s.script?.includes('displaced') ? 'heal' : 'safe'}`)
      return {
        code: 0,
        stdout: `present:${Buffer.from(activeCred).toString('base64')}`,
        timedOut: false,
        environmentResolved: true
      }
    }
  }))
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  try {
    const { getAntigravityAccountService: getSvc } = await import('./native-account-host')
    const { createAntigravityAccountUsageRecorder: makeRec } =
      await import('../rate-limits/providers/antigravity/antigravity-account-usage')
    for (let i = 0; i < 100; i++) {
      const target = { runtime: 'wsl' as const, wslDistro: `FakeDistro${i}` }
      const first = await getSvc(target)
      expect(await getSvc(target)).not.toBe(first)
      await expect(first.prepareForLaunch()).rejects.toThrow(/unavailable/)
    }
    const svc = await getSvc({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(await svc.readSelection()).toEqual({ selectedAccountId: null, accountIds: [] })
    expect(await svc.listAccounts()).toMatchObject({
      accounts: [],
      selectedAccountId: null,
      currentAccount: { email: 'a@example.invalid' }
    })
    for (const op of [
      () => svc.addCurrentAccount(),
      () => svc.selectAccount('x'),
      () => svc.removeAccount('x'),
      () => svc.renameAccount('x', 'n'),
      () => svc.reorderAccounts([]),
      () => svc.prepareForLaunch()
    ]) {
      await expect(op()).rejects.toThrow(/unavailable/)
    }
    await svc.syncDriftingAccounts()

    const rec = makeRec()
    const t = { runtime: 'wsl' as const, wslDistro: null }
    const snap = await rec.readSnapshot(t)
    expect(snap).toMatchObject({ accounts: [], login: null })
    const direct = await snap.readDirect?.({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(direct?.login?.email).toBe('a@example.invalid')
    const lim = {
      provider: 'antigravity' as const,
      status: 'ok' as const,
      updatedAt: 1,
      session: null,
      weekly: null,
      error: null,
      windows: []
    }
    expect(await direct?.recorder.finish(t, direct.login!, lim)).toMatchObject({
      switched: false,
      accounts: []
    })
    activeCred = NEW
    expect(await direct?.recorder.finish(t, direct.login!, lim)).toMatchObject({
      switched: true,
      account: null,
      accounts: []
    })
    expect(await rec.seedCachedUsage(t, 'x', lim)).toEqual([])
    expect(await rec.readInactiveCandidates?.(t)).toMatchObject({ accounts: [] })
    expect(await rec.recordInactiveReadings?.(t, [])).toBeNull()

    defaultDistro = Symbol.for('u')
    await expect(getSvc({ runtime: 'wsl', wslDistro: null })).rejects.toThrow(/default WSL distro/)
    expect(wslCalls.every((entry) => entry === 'preferred:safe')).toBe(true)
    expect(await readFile(corruptVault, 'utf8')).toBe('not-a-valid-vault')
  } finally {
    if (origPlatform) {
      Object.defineProperty(process, 'platform', origPlatform)
    }
    vi.doUnmock('../../shared/shell/launch/agents/agy-shell-function')
    vi.doUnmock('../../shared/app-lifecycle/app-environment')
    vi.doUnmock('../wsl/discovery/wsl-default-distro')
    vi.doUnmock('../wsl/discovery/wsl-background-distro-gate')
    vi.doUnmock('../wsl/execution/wsl-runner')
    vi.resetModules()
  }
})
