import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WinAcl from '../../../windows/windows-directory-acl'
import type * as TrustWorkerClient from '../project-trust/codex-project-trust-worker-client'
import type { CodexHookPassWorkerRequest } from '../../hooks/installation/codex-hook-pass-worker'

const hooks = vi.hoisted(
  (): {
    onRead: ((path: string) => Promise<void>) | undefined
    onWrite: ((path: string) => Promise<void>) | undefined
    onLstat: ((path: string) => Promise<void>) | undefined
    grantDirAclAsync: ReturnType<typeof vi.fn<(dirPath: string) => Promise<void>>>
  } => ({
    onRead: undefined,
    onWrite: undefined,
    onLstat: undefined,
    grantDirAclAsync: vi.fn(async () => {})
  })
)

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (hooks.onLstat) {
        await hooks.onLstat(String(args[0]))
      }
      return actual.lstat(...args)
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (hooks.onRead) {
        await hooks.onRead(String(args[0]))
      }
      return actual.readFile(...args)
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      if (hooks.onWrite) {
        await hooks.onWrite(String(args[0]))
      }
      return actual.writeFile(...args)
    }
  }
})

vi.mock('../../../windows/windows-directory-acl', async (importOriginal) => {
  const actual = await importOriginal<typeof WinAcl>()
  return {
    ...actual,
    grantDirAclAsync: (dirPath: string) => hooks.grantDirAclAsync(dirPath)
  }
})

vi.mock('../project-trust/codex-project-trust-worker-client', async (importOriginal) => {
  const actual = await importOriginal<typeof TrustWorkerClient>()
  const worker = await import('../../hooks/installation/codex-hook-pass-worker')
  return {
    ...actual,
    runCodexHookPassOnTrustWorker: (request: CodexHookPassWorkerRequest) =>
      worker.runCodexHookPassRequest(request)
  }
})

import {
  getCodexHookTrustMemoPath,
  memoizeCodexHookAnswerAsync,
  readEveryMemoizedCodexHookHashesAsync
} from './codex-hook-trust-memo'
import {
  getInPlaceCodexHookHome,
  getManagedCodexHookHome,
  readStopgapOrcaHashesAsync
} from './codex-hook-orca-approvals'
import { reconcileCodexAccountHomeHook } from '../../hooks/reconciliation/codex-account-home-hook'
import { reconcileCodexHookEntriesInHome } from '../../hooks/reconciliation/codex-real-home-hook-install'
import { CodexHookLaunchPreparation } from '../../hooks/installation/codex-hook-launch-preparation'
import {
  _internals as hashLookupInternals,
  resolveCodexHookAnswer,
  startCodexHookHashLookup
} from './codex-hook-hash-lookup'
import { fingerprintCodexSync } from './codex-hook-trust-derivation'
import { buildCodexHookCommand } from '../../hooks/definitions/codex-hook-command-form'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  getCodexTrustGrantLedgerPath,
  readCodexTrustGrantLedgerHomeAsync,
  writeCodexTrustGrantLedgerHome
} from '../grants/codex-trust-grant-ledger'
import {
  buildCodexManagedHook,
  getManagedScriptPath
} from '../../hooks/definitions/codex-hook-definition'
import {
  computeCodexTrustKey,
  normalizeCodexHookTrustLookupKey
} from '../identity/codex-trust-identity'
import { getCodexHookTrustSignature } from '../../hooks/definitions/codex-hook-identity'
import { upsertHookTrustEntries } from '../toml/config-toml-trust'

async function flushAsyncTurns(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

describe('async Codex hook trust memo and stopgap reads', () => {
  let root: string
  const originalPlatform = process.platform

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-codex-trust-async-'))
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('CODEX_HOME', join(root, 'codex-home'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude-home'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    await mkdir(join(root, 'user-data'), { recursive: true })
    hooks.grantDirAclAsync.mockClear()
  })

  afterEach(async () => {
    hashLookupInternals.resetForTesting()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    hooks.onRead = undefined
    hooks.onWrite = undefined
    hooks.onLstat = undefined
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it('serializes concurrent memoizeCodexHookAnswerAsync updates so neither answer is lost', async () => {
    const memoPath = getCodexHookTrustMemoPath()
    const command = '/tmp/orca-codex-hook.sh'
    const firstPaused = Promise.withResolvers<void>()
    const allowFirst = Promise.withResolvers<void>()
    let reads = 0
    hooks.onRead = async (path) => {
      if (path !== memoPath) {
        return
      }
      reads += 1
      if (reads === 1) {
        firstPaused.resolve()
        await allowFirst.promise
      }
    }

    const first = memoizeCodexHookAnswerAsync('/bin/codex-a', 'fp-a', command, {
      kind: 'hashes',
      codexVersion: 'codex-cli 0.171.0',
      hashes: { session_start: 'hash-a' }
    })
    await firstPaused.promise

    // Launch a second derivation while the first is mid-read; without serialization both read the
    // empty memo and the slower rename overwrites the other binary's record.
    const second = memoizeCodexHookAnswerAsync('/bin/codex-b', 'fp-b', command, {
      kind: 'hashes',
      codexVersion: 'codex-cli 0.172.0',
      hashes: { session_start: 'hash-b' }
    })
    await flushAsyncTurns()
    expect(reads).toBe(1)

    allowFirst.resolve()
    await Promise.all([first, second])

    const saved = JSON.parse(await readFile(memoPath, 'utf-8'))
    expect(saved.versions['codex-cli 0.171.0']?.hashes?.session_start).toBe('hash-a')
    expect(saved.versions['codex-cli 0.172.0']?.hashes?.session_start).toBe('hash-b')
    expect(await readEveryMemoizedCodexHookHashesAsync()).toEqual(
      expect.arrayContaining([{ session_start: 'hash-a' }, { session_start: 'hash-b' }])
    )
  })

  it('repairs Windows userData ACL asynchronously and retries once on EPERM', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const memoPath = getCodexHookTrustMemoPath()
    let failedOnce = false
    hooks.onWrite = async (path) => {
      if (!failedOnce && path.startsWith(`${memoPath}.`)) {
        failedOnce = true
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
      }
    }

    await memoizeCodexHookAnswerAsync('/bin/codex-win', 'fp-win', '/tmp/orca-codex-hook.sh', {
      kind: 'hashes',
      codexVersion: 'codex-cli 0.172.0',
      hashes: { session_start: 'hash-win' }
    })

    expect(hooks.grantDirAclAsync).toHaveBeenCalledTimes(1)
    expect(hooks.grantDirAclAsync).toHaveBeenCalledWith(dirname(memoPath))
    expect(await readEveryMemoizedCodexHookHashesAsync()).toEqual([{ session_start: 'hash-win' }])
  })

  it('reads stopgap approvals asynchronously from config.toml, hooks.json, memo, and grant ledger', async () => {
    const runtimeHome = join(root, 'managed-home')
    await mkdir(runtimeHome, { recursive: true })
    const home = getManagedCodexHookHome(runtimeHome)
    const command = '/tmp/orca-codex-hook.sh'
    const hook = buildCodexManagedHook(command, 'SessionStart')
    await writeFile(
      home.hooksJsonPath,
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }] } })
    )
    const ledgerHash = 'sha256:1111111111111111111111111111111111111111111111111111111111111111'
    const trustEntry = {
      sourcePath: home.keySourcePaths[0],
      eventLabel: 'session_start' as const,
      groupIndex: 0,
      handlerIndex: 0,
      command,
      timeoutSec: hook.timeout,
      statusMessage: hook.statusMessage,
      trustedHash: ledgerHash,
      enabled: true
    }
    upsertHookTrustEntries(home.tomlPath, [trustEntry])
    writeCodexTrustGrantLedgerHome(
      runtimeHome,
      {
        binary: null,
        entries: {
          [normalizeCodexHookTrustLookupKey(computeCodexTrustKey(trustEntry))]: {
            signature: getCodexHookTrustSignature(trustEntry),
            trustedHash: ledgerHash
          }
        }
      },
      getCodexTrustGrantLedgerPath()
    )

    let completed = false
    const pending = readStopgapOrcaHashesAsync(home, command).then((hashes) => {
      completed = true
      return hashes
    })
    await Promise.resolve()
    expect(completed).toBe(false)
    expect((await pending).session_start).toBe(ledgerHash)
  })

  it('does not let an older Off account-home pass remove hooks after a newer On launch succeeds', async () => {
    const accountHome = join(root, 'account-home')
    await mkdir(accountHome, { recursive: true })
    const home = getInPlaceCodexHookHome(accountHome)
    const memoPath = getCodexHookTrustMemoPath()
    await writeFile(
      memoPath,
      JSON.stringify({
        versions: {
          'codex-cli 0.172.0': { command: '/tmp/hook.sh', hashes: { session_start: 'hash-a' } }
        }
      })
    )

    const offPaused = Promise.withResolvers<void>()
    const allowOff = Promise.withResolvers<void>()
    hooks.onRead = async (path) => {
      if (path !== memoPath) {
        return
      }
      hooks.onRead = undefined
      offPaused.resolve()
      await allowOff.promise
    }

    let enabled = false
    const offPass = reconcileCodexAccountHomeHook(accountHome, () => enabled, false)
    await offPaused.promise

    enabled = true
    const onPass = reconcileCodexHookEntriesInHome(home, {
      hashes: { session_start: 'hash-on' },
      isEnabled: () => enabled,
      convertOlderForms: false
    })
    await flushAsyncTurns()

    allowOff.resolve()
    await Promise.all([offPass, onPass])

    const hooksJson = JSON.parse(await readFile(home.hooksJsonPath, 'utf-8'))
    expect(hooksJson.hooks?.SessionStart?.length).toBeGreaterThan(0)
  })

  it('rechecks a definitive refusal that lands during the async stopgap read before installing', async () => {
    const runtimeHome = join(root, 'launch-runtime-home')
    const binDir = join(root, 'bin')
    await mkdir(runtimeHome, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const windows = process.platform === 'win32'
    const codexVersion = 'codex-cli stopgap-refusal-fixture'
    const codexBin = join(binDir, windows ? 'codex.cmd' : 'codex')
    const otherBin = join(binDir, windows ? 'other-codex.cmd' : 'other-codex')
    const script = windows
      ? `@echo ${codexVersion}\r\n`
      : `#!/bin/sh\nprintf '%s\\n' '${codexVersion}'\n`
    await writeFile(codexBin, script, { mode: 0o700 })
    await writeFile(otherBin, script, { mode: 0o700 })
    vi.stubEnv('PATH', [binDir, process.env.PATH].join(delimiter))

    const command = buildCodexHookCommand(getManagedScriptPath())
    const refusal = { kind: 'refused', codexVersion, failure: 'fixture refusal' } as const
    await memoizeCodexHookAnswerAsync(otherBin, fingerprintCodexSync(otherBin)!, command, refusal)

    const hydrated = Promise.withResolvers<void>()
    startCodexHookHashLookup(hydrated.promise, new Promise<void>(() => {}))

    const memoPath = getCodexHookTrustMemoPath()
    const stopgapPaused = Promise.withResolvers<void>()
    const allowStopgap = Promise.withResolvers<void>()
    hooks.onRead = async (path) => {
      if (path !== memoPath) {
        return
      }
      hooks.onRead = undefined
      stopgapPaused.resolve()
      await allowStopgap.promise
    }

    const prep = new CodexHookLaunchPreparation()
    const installPromise = prep.install(runtimeHome, false, () => true)
    await stopgapPaused.promise

    // Codex finishes with a definitive refusal while stopgap hashes are still being read.
    hydrated.resolve()
    expect(await resolveCodexHookAnswer(codexBin)).toEqual(refusal)

    allowStopgap.resolve()
    const status = await installPromise
    expect(status.managedHooksPresent).toBe(false)
    expect(JSON.parse(await readFile(join(runtimeHome, 'hooks.json'), 'utf-8'))).toEqual({
      hooks: {}
    })
  })

  it('installs stopgap hooks instead of honoring a stale disk-only memo refusal while a fresh probe is pending', async () => {
    const runtimeHome = join(root, 'stale-memo-runtime')
    const binDir = join(root, 'stale-memo-bin')
    await mkdir(runtimeHome, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const windows = process.platform === 'win32'
    const shim = join(binDir, windows ? 'codex.cmd' : 'codex')
    // The shim itself stays identical while the underlying binary upgraded; probe is still pending.
    await writeFile(
      shim,
      windows
        ? '@echo codex-cli upgraded-shim\r\n'
        : "#!/bin/sh\nprintf 'codex-cli upgraded-shim\\n'\n",
      { mode: 0o700 }
    )
    vi.stubEnv('PATH', [binDir, process.env.PATH].join(delimiter))

    const command = buildCodexHookCommand(getManagedScriptPath())
    await memoizeCodexHookAnswerAsync(shim, fingerprintCodexSync(shim)!, command, {
      kind: 'refused',
      codexVersion: 'codex-cli old-refused-behind-shim',
      failure: 'old version refused'
    })
    // Hold PATH hydration so zero-wait lookup returns pending and no fresh probe result is in memory yet.
    startCodexHookHashLookup(new Promise<void>(() => {}), new Promise<void>(() => {}))

    const prep = new CodexHookLaunchPreparation()
    const status = await prep.install(runtimeHome, false, () => true)
    expect(status.managedHooksPresent).toBe(true)
  })

  it('does not let an older Off refresh with configPreparation strip hooks installed by a newer On launch', async () => {
    const runtimeHome = join(root, 'refresh-runtime-home')
    const binDir = join(root, 'refresh-bin')
    await mkdir(runtimeHome, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const windows = process.platform === 'win32'
    const codexVersion = 'codex-cli refresh-race-fixture'
    const codexBin = join(binDir, windows ? 'codex.cmd' : 'codex')
    const script = windows
      ? `@echo ${codexVersion}\r\n`
      : `#!/bin/sh\nprintf '%s\\n' '${codexVersion}'\n`
    await writeFile(codexBin, script, { mode: 0o700 })
    vi.stubEnv('PATH', [binDir, process.env.PATH].join(delimiter))

    const command = buildCodexHookCommand(getManagedScriptPath())
    const answer = {
      kind: 'hashes' as const,
      codexVersion,
      hashes: {
        session_start: 'sha256:2222222222222222222222222222222222222222222222222222222222222222'
      }
    }
    await memoizeCodexHookAnswerAsync(codexBin, fingerprintCodexSync(codexBin)!, command, answer)

    const memoPath = getCodexHookTrustMemoPath()
    const offPaused = Promise.withResolvers<void>()
    const allowOff = Promise.withResolvers<void>()
    hooks.onRead = async (path) => {
      if (path !== memoPath) {
        return
      }
      hooks.onRead = undefined
      offPaused.resolve()
      await allowOff.promise
    }

    let enabled = false
    const prep = new CodexHookLaunchPreparation()
    const getStatus = (homePath: string) => ({
      agent: 'codex' as const,
      state: 'not_installed' as const,
      configPath: join(homePath, 'hooks.json'),
      managedHooksPresent: false,
      detail: null
    })
    let configRan = false
    const configPreparation = {
      run: () => {
        configRan = true
        return true
      },
      complete: () => {},
      pendingMirror: () => null,
      settle: () => {}
    }

    const offRefresh = prep.refreshRuntimeUserHooksForLaunchPrep(
      runtimeHome,
      getStatus,
      configPreparation,
      () => enabled
    )
    await offPaused.promise

    // Hooks turn On and a newer launch installs hooks while the older Off refresh is paused.
    enabled = true
    const onInstall = prep.install(runtimeHome, false, () => enabled)
    await flushAsyncTurns()

    allowOff.resolve()
    await Promise.all([offRefresh, onInstall])

    expect(configRan).toBe(true)
    const hooksJson = JSON.parse(await readFile(join(runtimeHome, 'hooks.json'), 'utf-8'))
    expect(hooksJson.hooks?.SessionStart?.length).toBeGreaterThan(0)
  })

  it('still mirrors updated system user hooks when hooks flip Off to On during refresh with no second launch', async () => {
    const runtimeHome = join(root, 'solo-refresh-runtime-home')
    const systemCodexHome = getSystemCodexHomePath()
    const binDir = join(root, 'solo-refresh-bin')
    await mkdir(runtimeHome, { recursive: true })
    await mkdir(systemCodexHome, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const windows = process.platform === 'win32'
    const codexVersion = 'codex-cli solo-refresh-fixture'
    const codexBin = join(binDir, windows ? 'codex.cmd' : 'codex')
    const script = windows
      ? `@echo ${codexVersion}\r\n`
      : `#!/bin/sh\nprintf '%s\\n' '${codexVersion}'\n`
    await writeFile(codexBin, script, { mode: 0o700 })
    vi.stubEnv('PATH', [binDir, process.env.PATH].join(delimiter))

    const command = buildCodexHookCommand(getManagedScriptPath())
    await memoizeCodexHookAnswerAsync(codexBin, fingerprintCodexSync(codexBin)!, command, {
      kind: 'hashes',
      codexVersion,
      hashes: {
        session_start: 'sha256:3333333333333333333333333333333333333333333333333333333333333333'
      }
    })
    await writeFile(
      join(systemCodexHome, 'hooks.json'),
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo user-hook-b' }] }] }
      })
    )

    const memoPath = getCodexHookTrustMemoPath()
    const offPaused = Promise.withResolvers<void>()
    const allowOff = Promise.withResolvers<void>()
    hooks.onRead = async (path) => {
      if (path !== memoPath) {
        return
      }
      hooks.onRead = undefined
      offPaused.resolve()
      await allowOff.promise
    }

    let enabled = false
    const prep = new CodexHookLaunchPreparation()
    const getStatus = (homePath: string) => ({
      agent: 'codex' as const,
      state: 'not_installed' as const,
      configPath: join(homePath, 'hooks.json'),
      managedHooksPresent: false,
      detail: null
    })

    const offRefresh = prep.refreshRuntimeUserHooksForLaunchPrep(
      runtimeHome,
      getStatus,
      undefined,
      () => enabled
    )
    await offPaused.promise

    // User flips hooks On with no second launch; updated system user hooks must still be mirrored.
    enabled = true
    allowOff.resolve()
    await offRefresh

    const runtimeHooks = await readFile(join(runtimeHome, 'hooks.json'), 'utf-8')
    expect(runtimeHooks).toContain('echo user-hook-b')
  })

  it('uses a newly remembered refusal instead of stale hashes when refresh flips Off to On', async () => {
    const runtimeHome = join(root, 'stale-hash-refresh-home')
    const binDir = join(root, 'stale-hash-bin')
    await mkdir(runtimeHome, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const windows = process.platform === 'win32'
    const codexVersion = 'codex-cli stale-hash-refused'
    const codexBin = join(binDir, windows ? 'codex.cmd' : 'codex')
    const otherBin = join(binDir, windows ? 'other-codex.cmd' : 'other-codex')
    const script = windows
      ? `@echo ${codexVersion}\r\n`
      : `#!/bin/sh\nprintf '%s\\n' '${codexVersion}'\n`
    await writeFile(codexBin, script, { mode: 0o700 })
    await writeFile(otherBin, script, { mode: 0o700 })
    vi.stubEnv('PATH', [binDir, process.env.PATH].join(delimiter))

    const command = buildCodexHookCommand(getManagedScriptPath())
    await memoizeCodexHookAnswerAsync(codexBin, fingerprintCodexSync(codexBin)!, command, {
      kind: 'hashes',
      codexVersion: 'codex-cli previous-ok',
      hashes: {
        session_start: 'sha256:4444444444444444444444444444444444444444444444444444444444444444'
      }
    })
    const refusal = { kind: 'refused', codexVersion, failure: 'refused after probe' } as const
    await memoizeCodexHookAnswerAsync(otherBin, fingerprintCodexSync(otherBin)!, command, refusal)
    startCodexHookHashLookup(Promise.resolve(), new Promise<void>(() => {}))

    const runtimeHooksPath = join(runtimeHome, 'hooks.json')
    await writeFile(runtimeHooksPath, '{"hooks":{}}\n')
    const snapshotPaused = Promise.withResolvers<void>()
    const allowSnapshot = Promise.withResolvers<void>()
    hooks.onLstat = async (path) => {
      if (path !== runtimeHooksPath) {
        return
      }
      hooks.onLstat = undefined
      snapshotPaused.resolve()
      await allowSnapshot.promise
    }

    let enabled = false
    const prep = new CodexHookLaunchPreparation()
    const getStatus = (homePath: string) => ({
      agent: 'codex' as const,
      state: 'not_installed' as const,
      configPath: join(homePath, 'hooks.json'),
      managedHooksPresent: false,
      detail: null
    })

    const offRefresh = prep.refreshRuntimeUserHooksForLaunchPrep(
      runtimeHome,
      getStatus,
      undefined,
      () => enabled
    )
    await snapshotPaused.promise

    // Probe finishes with a refusal and hooks flip On while reuseCompletedPreparation is mid-snapshot.
    expect(await resolveCodexHookAnswer(codexBin)).toEqual(refusal)
    enabled = true
    allowSnapshot.resolve()
    const status = await offRefresh

    expect(status.managedHooksPresent).toBe(false)
    expect(JSON.parse(await readFile(runtimeHooksPath, 'utf-8'))).toEqual({ hooks: {} })
  })

  it('re-mirrors system settings saved while reuseCompletedPreparation checks context', async () => {
    const runtimeHome = join(root, 'cache-revalidate-runtime')
    const systemCodexHome = getSystemCodexHomePath()
    const binDir = join(root, 'cache-revalidate-bin')
    await mkdir(runtimeHome, { recursive: true })
    await mkdir(systemCodexHome, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const windows = process.platform === 'win32'
    const codexVersion = 'codex-cli cache-revalidate'
    const codexBin = join(binDir, windows ? 'codex.cmd' : 'codex')
    const script = windows
      ? `@echo ${codexVersion}\r\n`
      : `#!/bin/sh\nprintf '%s\\n' '${codexVersion}'\n`
    await writeFile(codexBin, script, { mode: 0o700 })
    vi.stubEnv('PATH', [binDir, process.env.PATH].join(delimiter))

    const command = buildCodexHookCommand(getManagedScriptPath())
    await memoizeCodexHookAnswerAsync(codexBin, fingerprintCodexSync(codexBin)!, command, {
      kind: 'hashes',
      codexVersion,
      hashes: {
        session_start: 'sha256:5555555555555555555555555555555555555555555555555555555555555555'
      }
    })
    const systemConfigPath = join(systemCodexHome, 'config.toml')
    await writeFile(systemConfigPath, 'model = "v1"\n')

    const prep = new CodexHookLaunchPreparation()
    const makeConfigPrep = () => {
      let ran = false
      let pending = true
      return {
        didRun: () => ran,
        prep: {
          run: () => {
            ran = true
            pending = false
            return true
          },
          complete: () => {},
          pendingMirror: () =>
            pending ? { runtimeHomePath: runtimeHome, systemHomePath: systemCodexHome } : null,
          settle: () => {
            ran = true
            pending = false
          }
        }
      }
    }

    // Seed the completed preparation cache for model = "v1".
    const first = makeConfigPrep()
    await prep.installForLaunchPrep(runtimeHome, false, () => true, first.prep)
    expect(await readFile(join(runtimeHome, 'config.toml'), 'utf-8')).toContain('model = "v1"')

    // Pause the second launch before system config.toml is snapshotted, then save "v2".
    const runtimeHooksPath = join(runtimeHome, 'hooks.json')
    const snapshotPaused = Promise.withResolvers<void>()
    const allowSnapshot = Promise.withResolvers<void>()
    hooks.onLstat = async (path) => {
      if (path !== runtimeHooksPath) {
        return
      }
      hooks.onLstat = undefined
      snapshotPaused.resolve()
      await allowSnapshot.promise
    }

    const second = makeConfigPrep()
    const secondRun = prep.installForLaunchPrep(runtimeHome, false, () => true, second.prep)
    await snapshotPaused.promise
    await writeFile(systemConfigPath, 'model = "v2"\n')
    allowSnapshot.resolve()
    await secondRun

    expect(second.didRun()).toBe(true)
    expect(await readFile(join(runtimeHome, 'config.toml'), 'utf-8')).toContain('model = "v2"')
  })

  it('refreshes captured hashes before fallback install when a refusal lands during input snapshot', async () => {
    const runtimeHome = join(root, 'snapshot-refusal-runtime')
    const binDir = join(root, 'snapshot-refusal-bin')
    await mkdir(runtimeHome, { recursive: true })
    await mkdir(binDir, { recursive: true })
    const windows = process.platform === 'win32'
    const codexVersion = 'codex-cli snapshot-refusal-fixture'
    const codexBin = join(binDir, windows ? 'codex.cmd' : 'codex')
    const otherBin = join(binDir, windows ? 'other-codex.cmd' : 'other-codex')
    const script = windows
      ? `@echo ${codexVersion}\r\n`
      : `#!/bin/sh\nprintf '%s\\n' '${codexVersion}'\n`
    await writeFile(codexBin, script, { mode: 0o700 })
    await writeFile(otherBin, script, { mode: 0o700 })
    vi.stubEnv('PATH', [binDir, process.env.PATH].join(delimiter))

    const command = buildCodexHookCommand(getManagedScriptPath())
    await memoizeCodexHookAnswerAsync(codexBin, fingerprintCodexSync(codexBin)!, command, {
      kind: 'hashes',
      codexVersion: 'codex-cli old-ok',
      hashes: {
        session_start: 'sha256:6666666666666666666666666666666666666666666666666666666666666666'
      }
    })
    const refusal = { kind: 'refused', codexVersion, failure: 'upgraded refusal' } as const
    await memoizeCodexHookAnswerAsync(otherBin, fingerprintCodexSync(otherBin)!, command, refusal)

    const runtimeHooksPath = join(runtimeHome, 'hooks.json')
    await writeFile(runtimeHooksPath, '{"hooks":{}}\n')
    const snapshotPaused = Promise.withResolvers<void>()
    const allowSnapshot = Promise.withResolvers<void>()
    hooks.onLstat = async (path) => {
      if (path !== runtimeHooksPath) {
        return
      }
      hooks.onLstat = undefined
      snapshotPaused.resolve()
      await allowSnapshot.promise
    }

    const prep = new CodexHookLaunchPreparation()
    const installRun = prep.installForLaunchPrep(runtimeHome, false, () => true)
    await snapshotPaused.promise

    // Codex probe remembers a definitive refusal while input snapshot is in flight.
    startCodexHookHashLookup(Promise.resolve(), new Promise<void>(() => {}))
    expect(await resolveCodexHookAnswer(codexBin)).toEqual(refusal)
    allowSnapshot.resolve()
    const status = await installRun

    expect(status.managedHooksPresent).toBe(false)
    expect(JSON.parse(await readFile(runtimeHooksPath, 'utf-8'))).toEqual({ hooks: {} })
  })

  it('retries async grant ledger read when a concurrent same-process write overlaps it', async () => {
    const ledgerTarget = join(root, 'ledger-target.json')
    const ledgerLink = join(root, 'ledger-link.json')
    await writeFile(ledgerTarget, '{"version":1,"homes":{}}\n')
    let linked = true
    try {
      await symlink(ledgerTarget, ledgerLink)
    } catch {
      linked = false
    }
    const ledgerPath = linked ? ledgerLink : ledgerTarget
    const homeA = join(root, 'home-a')
    const homeB = join(root, 'home-b')
    writeCodexTrustGrantLedgerHome(
      homeA,
      { binary: null, entries: { k1: { signature: 's1', trustedHash: 'h1' } } },
      ledgerPath
    )

    let reads = 0
    hooks.onRead = async (path) => {
      if (path !== ledgerPath) {
        return
      }
      reads += 1
      // Overlap all 3 retry attempts with same-process writes; must return latest persisted ledger, never empty.
      writeCodexTrustGrantLedgerHome(
        homeB,
        { binary: null, entries: { k2: { signature: 's2', trustedHash: `h2-${reads}` } } },
        ledgerPath
      )
    }

    const result = await readCodexTrustGrantLedgerHomeAsync(homeB, ledgerPath)
    expect(result?.entries.k2?.trustedHash).toBe('h2-3')
    expect(reads).toBe(3)
    if (linked) {
      expect((await lstat(ledgerLink)).isSymbolicLink()).toBe(true)
      expect(
        (await readCodexTrustGrantLedgerHomeAsync(homeA, ledgerTarget))?.entries.k1?.trustedHash
      ).toBe('h1')
    }
  })
})
