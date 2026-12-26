import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'
import {
  buildInheritedLocalPtyEnvironment,
  enforceLocalPtySpawnEnvironmentOverrides
} from '../../providers/local-pty/local-pty-spawn-environment'
import {
  discoveryQueue,
  type WorkerThreadServerEvent
} from '../../worker-thread-child-process/worker-thread-child-process-protocol'
import { readValidGitConfigEnvCount } from '../../../shared/git/commands/git-credential-prompt-env'
import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_DWORD,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_MULTI_SZ,
  type WindowsNativeRegistryModule,
  type WindowsNativeRegistryValue
} from '../../windows/windows-native-registry'
import {
  __setWindowsEnvironmentRegistryLoaderForTests,
  applyWindowsRegistryEnvironment,
  applyWindowsRegistryEnvironmentDelta,
  primeWindowsEnvironmentRegistryBaseline
} from './windows-environment-registry'
import { invalidatePersistedWindowsPathCache } from './windows-environment-path'
import {
  readWindowsPathRegistry,
  WINDOWS_ENVIRONMENT_REGISTRY_CACHE_TTL_MS
} from './windows-path-registry-reader'

const HK = { CU: 0x80000001, LM: 0x80000002 }
const MACHINE_KEY = 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const USER_KEY = 'Environment'
const VOLATILE_KEY = 'Volatile Environment'

type MockHive = Record<string, WindowsNativeRegistryValue | undefined> | null | Error

function regSz(name: string, value: string): WindowsNativeRegistryValue {
  return { name, type: 1, value }
}

function regExpandSz(name: string, value: string): WindowsNativeRegistryValue {
  return { name, type: WINDOWS_REG_EXPAND_SZ, value }
}

function makeRegistry(hives: {
  hklm?: MockHive
  hkcu?: MockHive
  volatile?: MockHive
}): WindowsNativeRegistryModule {
  return {
    HK,
    getRegistryKey(root, path) {
      let target: MockHive = null
      if (root === HK.LM && path === MACHINE_KEY) {
        target = hives.hklm ?? {}
      } else if (root === HK.CU && path === USER_KEY) {
        target = hives.hkcu ?? {}
      } else if (root === HK.CU && path === VOLATILE_KEY) {
        target = hives.volatile ?? {}
      }
      if (target instanceof Error) {
        throw target
      }
      return target
    }
  }
}

afterEach(() => {
  __setWindowsEnvironmentRegistryLoaderForTests(undefined)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('windows-environment-registry', () => {
  it('adds new vars, updates changed vars, and deletes removed baseline vars without wiping volatile or non-registry vars', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hives: { hklm?: MockHive; hkcu?: MockHive; volatile?: MockHive } = {
      hklm: {
        MACHINE_KEEP: regSz('MACHINE_KEEP', 'm1'),
        MACHINE_DROP: regSz('MACHINE_DROP', 'drop-m')
      },
      hkcu: {
        USER_UPDATE: regSz('USER_UPDATE', 'old'),
        USER_DROP: regSz('USER_DROP', 'drop-u')
      }
    }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry(hives))

    primeWindowsEnvironmentRegistryBaseline()

    hives = {
      hklm: {
        MACHINE_KEEP: regSz('MACHINE_KEEP', 'm2'),
        MACHINE_NEW: regSz('MACHINE_NEW', 'm-new')
      },
      hkcu: {
        USER_UPDATE: regSz('USER_UPDATE', 'new'),
        USER_NEW: regSz('USER_NEW', 'u-new')
      }
    }
    invalidatePersistedWindowsPathCache()

    const firstEnv: NodeJS.ProcessEnv = {
      USERPROFILE: 'C:\\Users\\alice',
      ORCA_CUSTOM: 'keep-me',
      MACHINE_KEEP: 'm1',
      MACHINE_DROP: 'drop-m',
      USER_UPDATE: 'old',
      USER_DROP: 'drop-u'
    }
    applyWindowsRegistryEnvironment(firstEnv)

    expect(firstEnv).toEqual({
      USERPROFILE: 'C:\\Users\\alice',
      ORCA_CUSTOM: 'keep-me',
      MACHINE_KEEP: 'm2',
      MACHINE_NEW: 'm-new',
      USER_UPDATE: 'new',
      USER_NEW: 'u-new'
    })

    // Sequential spawn detects variables removed after the previous read.
    hives = {
      hklm: { MACHINE_KEEP: regSz('MACHINE_KEEP', 'm2') },
      hkcu: { USER_UPDATE: regSz('USER_UPDATE', 'new') }
    }
    invalidatePersistedWindowsPathCache()
    const secondEnv: NodeJS.ProcessEnv = {
      USERPROFILE: 'C:\\Users\\alice',
      ORCA_CUSTOM: 'keep-me',
      MACHINE_KEEP: 'm2',
      MACHINE_NEW: 'm-new',
      USER_UPDATE: 'new',
      USER_NEW: 'u-new'
    }
    applyWindowsRegistryEnvironment(secondEnv)

    expect(secondEnv).toEqual({
      USERPROFILE: 'C:\\Users\\alice',
      ORCA_CUSTOM: 'keep-me',
      MACHINE_KEEP: 'm2',
      USER_UPDATE: 'new'
    })
  })

  it('gives HKCU precedence over HKLM and replaces existing keys case-insensitively without duplicates', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hives: { hklm?: MockHive; hkcu?: MockHive } = {
      hklm: {
        MY_VAR: regSz('MY_VAR', 'stale'),
        MixedKey: regSz('MixedKey', 'stale-mixed')
      }
    }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry(hives))
    primeWindowsEnvironmentRegistryBaseline()

    hives = {
      hklm: {
        MY_VAR: regSz('MY_VAR', 'machine'),
        MixedKey: regSz('MixedKey', 'machine-mixed')
      },
      hkcu: {
        my_var: regSz('my_var', 'user')
      }
    }
    invalidatePersistedWindowsPathCache()

    const env: NodeJS.ProcessEnv = {
      My_Var: 'stale',
      MIXEDKEY: 'stale-mixed',
      mixedkey: 'dup-mixed'
    }
    applyWindowsRegistryEnvironment(env)

    expect(Object.keys(env).filter((k) => k.toUpperCase() === 'MY_VAR')).toEqual(['My_Var'])
    expect(env.My_Var).toBe('user')
    expect(Object.keys(env).filter((k) => k.toUpperCase() === 'MIXEDKEY')).toEqual(['MIXEDKEY'])
    expect(env.MIXEDKEY).toBe('machine-mixed')
  })

  it('protects USERNAME, HKCU Volatile Environment keys, Path, TEMP, and TMP', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    __setWindowsEnvironmentRegistryLoaderForTests(() =>
      makeRegistry({
        hklm: {
          USERNAME: regSz('USERNAME', 'SYSTEM'),
          APPDATA: regSz('APPDATA', 'C:\\Windows\\System32\\config\\systemprofile\\AppData'),
          Path: regExpandSz('Path', 'C:\\FromMachine'),
          TEMP: regExpandSz('TEMP', '%SystemRoot%\\TEMP'),
          TMP: regExpandSz('TMP', '%SystemRoot%\\TEMP'),
          SAFE_VAR: regSz('SAFE_VAR', 'ok')
        },
        hkcu: {
          PATH: regExpandSz('PATH', 'C:\\FromUser'),
          path: regSz('path', 'C:\\FromUserLower'),
          TEMP: regExpandSz('TEMP', '%USERPROFILE%\\AppData\\Local\\Temp'),
          TMP: regExpandSz('TMP', '%USERPROFILE%\\AppData\\Local\\Temp')
        },
        volatile: {
          APPDATA: regSz('APPDATA', 'C:\\Users\\John Smith\\AppData\\Roaming')
        }
      })
    )

    const env: NodeJS.ProcessEnv = {
      USERPROFILE: 'C:\\Users\\John Smith',
      USERNAME: 'alice',
      APPDATA: 'C:\\Users\\John Smith\\AppData\\Roaming',
      Path: 'C:\\Orca\\shims;C:\\Existing',
      TEMP: 'C:\\Users\\JOHNSM~1\\AppData\\Local\\Temp',
      TMP: 'C:\\Users\\JOHNSM~1\\AppData\\Local\\Temp'
    }
    applyWindowsRegistryEnvironment(env)

    expect(env.USERNAME).toBe('alice')
    expect(env.APPDATA).toBe('C:\\Users\\John Smith\\AppData\\Roaming')
    expect(env.Path).toBe('C:\\Orca\\shims;C:\\Existing')
    expect(env.TEMP).toBe('C:\\Users\\JOHNSM~1\\AppData\\Local\\Temp')
    expect(env.TMP).toBe('C:\\Users\\JOHNSM~1\\AppData\\Local\\Temp')
    expect(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH')).toEqual(['Path'])
    expect(env.SAFE_VAR).toBe('ok')
  })

  it('expands HKCU self-references against HKLM and leaves unmatched self-references literal', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    __setWindowsEnvironmentRegistryLoaderForTests(() =>
      makeRegistry({
        hklm: {
          JAVA_OPTS: regSz('JAVA_OPTS', '-Xmx2g')
        },
        hkcu: {
          JAVA_OPTS: regExpandSz('JAVA_OPTS', '%JAVA_OPTS% -Dfoo'),
          ONLY_USER: regExpandSz('ONLY_USER', '%ONLY_USER% -Dbar')
        }
      })
    )

    const env: NodeJS.ProcessEnv = {}
    applyWindowsRegistryEnvironment(env)

    expect(env.JAVA_OPTS).toBe('-Xmx2g -Dfoo')
    expect(env.ONLY_USER).toBe('%ONLY_USER% -Dbar')
  })

  it('preserves session overrides when unprimed and shares the 30s hive cache with WM_SETTINGCHANGE invalidation', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let keyReads = 0
    let hkcu: Record<string, WindowsNativeRegistryValue | undefined> = {
      HTTP_PROXY: regSz('HTTP_PROXY', 'http://reg:8080')
    }
    __setWindowsEnvironmentRegistryLoaderForTests(() => ({
      HK,
      getRegistryKey(root, path) {
        keyReads += 1
        if (root === HK.CU && path === USER_KEY) {
          return hkcu
        }
        return {}
      }
    }))

    // Unprimed apply must never overwrite an existing session override.
    const unprimedEnv: NodeJS.ProcessEnv = { HTTP_PROXY: 'http://session:9090' }
    const start = Date.now()
    applyWindowsRegistryEnvironment(unprimedEnv, { now: start })
    expect(unprimedEnv.HTTP_PROXY).toBe('http://session:9090')
    const readsAfterFirst = keyReads

    // Subsequent path + env reads within 30 s share the cached snapshot (0 extra hive reads).
    expect(readWindowsPathRegistry()).toEqual([
      { failed: false, value: '' },
      { failed: false, value: '' }
    ])
    const deltaNoChange: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(deltaNoChange, {}, { now: start + 5_000 })
    expect(deltaNoChange).toEqual({})
    expect(keyReads).toBe(readsAfterFirst)

    // After WM_SETTINGCHANGE invalidation, a new registry value propagates immediately.
    hkcu = {
      HTTP_PROXY: regSz('HTTP_PROXY', 'http://reg:8080'),
      FOO: regSz('FOO', 'bar')
    }
    invalidatePersistedWindowsPathCache()
    const deltaAfterSetx: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(deltaAfterSetx, {}, { now: start + 5_000 })
    expect(deltaAfterSetx).toEqual({ FOO: 'bar' })
    expect(keyReads).toBeGreaterThan(readsAfterFirst)

    // Advancing past the 30 s TTL refreshes without explicit invalidation.
    const readsBeforeTtl = keyReads
    hkcu = {
      HTTP_PROXY: regSz('HTTP_PROXY', 'http://reg:8080'),
      FOO: regSz('FOO', 'baz')
    }
    const deltaAfterTtl: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(
      deltaAfterTtl,
      {},
      { now: start + 5_000 + WINDOWS_ENVIRONMENT_REGISTRY_CACHE_TTL_MS }
    )
    expect(deltaAfterTtl).toEqual({ FOO: 'baz' })
    expect(keyReads).toBeGreaterThan(readsBeforeTtl)
  })

  it('expands REG_EXPAND_SZ order-independently, handles cycles and unmatched tokens, and keeps REG_SZ literal', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    __setWindowsEnvironmentRegistryLoaderForTests(() =>
      makeRegistry({
        hkcu: {
          FIRST_A: regExpandSz('FIRST_A', '%SECOND_B%\\bin;%UNKNOWN_TOKEN%'),
          SECOND_B: regExpandSz('SECOND_B', '%USERPROFILE%\\tools'),
          LITERAL_SZ: regSz('LITERAL_SZ', 'a%USERPROFILE%b'),
          REF_TO_LITERAL: regExpandSz('REF_TO_LITERAL', 'wrap-%LITERAL_SZ%'),
          STRAY_PCT: regExpandSz('STRAY_PCT', 'C:\\my%20tools\\%USERPROFILE%'),
          CYCLE_1: regExpandSz('CYCLE_1', '%CYCLE_2%'),
          CYCLE_2: regExpandSz('CYCLE_2', '%CYCLE_1%')
        }
      })
    )

    const env: NodeJS.ProcessEnv = { USERPROFILE: 'C:\\Users\\alice' }
    applyWindowsRegistryEnvironment(env)

    expect(env.FIRST_A).toBe('C:\\Users\\alice\\tools\\bin;%UNKNOWN_TOKEN%')
    expect(env.SECOND_B).toBe('C:\\Users\\alice\\tools')
    expect(env.LITERAL_SZ).toBe('a%USERPROFILE%b')
    expect(env.REF_TO_LITERAL).toBe('wrap-a%USERPROFILE%b')
    expect(env.STRAY_PCT).toBe('C:\\my%20tools\\C:\\Users\\alice')
    expect(env.CYCLE_1).toBe('%CYCLE_1%')
    expect(env.CYCLE_2).toBe('%CYCLE_2%')
  })

  it('skips non-string entries, handles null hives, suppresses deletions on partial failure, and degrades cleanly', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hklm: MockHive = {
      DROP_LATER: regSz('DROP_LATER', 'v1'),
      NUM: { name: 'NUM', type: WINDOWS_REG_DWORD, value: 42 },
      BIN: { name: 'BIN', type: 3, value: [1, 2, 3] },
      MULTI: { name: 'MULTI', type: WINDOWS_REG_MULTI_SZ, value: ['a', 'b'] }
    }
    let hkcu: MockHive = null
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hklm, hkcu }))

    primeWindowsEnvironmentRegistryBaseline()

    // Partial failure: unreadable HKLM must keep HKCU updates and must not delete DROP_LATER.
    hklm = new Error('ERROR_ACCESS_DENIED')
    hkcu = { HEALTHY_USER: regSz('HEALTHY_USER', 'ok') }
    invalidatePersistedWindowsPathCache()
    const partialEnv: NodeJS.ProcessEnv = { DROP_LATER: 'v1' }
    applyWindowsRegistryEnvironment(partialEnv)

    expect(partialEnv).toEqual({ DROP_LATER: 'v1', HEALTHY_USER: 'ok' })

    // Missing native addon never throws.
    __setWindowsEnvironmentRegistryLoaderForTests(() => {
      throw new Error("Cannot find module '@orca/windows-registry'")
    })
    const safeEnv: NodeJS.ProcessEnv = { KEEP: 'yes' }
    expect(() => applyWindowsRegistryEnvironment(safeEnv)).not.toThrow()
    expect(safeEnv).toEqual({ KEEP: 'yes' })

    // Non-win32 is always a no-op even when a registry loader exists.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    __setWindowsEnvironmentRegistryLoaderForTests(() =>
      makeRegistry({ hkcu: { SHOULD_NOT_APPEAR: regSz('SHOULD_NOT_APPEAR', '1') } })
    )
    const linuxEnv: NodeJS.ProcessEnv = {}
    applyWindowsRegistryEnvironment(linuxEnv)
    expect(linuxEnv).toEqual({})
  })

  it('refreshes daemon and local PTY environments while honoring explicit overrides, envToDelete, git-config protocol, and scrubbing', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('__COMPAT_LAYER', 'DetectorsAppHealth')
    vi.stubEnv('Chrome_Crashpad_Pipe_Name', '\\\\.\\pipe\\stale')
    __setWindowsEnvironmentRegistryLoaderForTests(() =>
      makeRegistry({
        hkcu: {
          COPILOT_MODEL: regSz('COPILOT_MODEL', 'updated-model'),
          STALE_OVERRIDE: regSz('STALE_OVERRIDE', 'from-registry'),
          REMOVE_ME: regSz('REMOVE_ME', 'from-registry'),
          GIT_CONFIG_KEY_5: regSz('GIT_CONFIG_KEY_5', 'stale.key'),
          Chrome_Crashpad_Pipe_Name: regSz('Chrome_Crashpad_Pipe_Name', '\\\\.\\pipe\\reg-stale'),
          __COMPAT_LAYER: regSz('__COMPAT_LAYER', 'DetectorsAppHealth')
        }
      })
    )

    const daemonEnv = createDaemonPtyEnvironment({
      sessionId: 'pane',
      cols: 80,
      rows: 24,
      env: {
        stale_override: 'from-explicit',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'credential.interactive',
        GIT_CONFIG_VALUE_0: 'false'
      },
      envToDelete: ['REMOVE_ME']
    })
    expect(daemonEnv.COPILOT_MODEL).toBe('updated-model')
    expect(Object.keys(daemonEnv).filter((k) => k.toUpperCase() === 'STALE_OVERRIDE')).toEqual([
      'stale_override'
    ])
    expect(daemonEnv.stale_override).toBe('from-explicit')
    expect(daemonEnv.REMOVE_ME).toBeUndefined()
    expect(daemonEnv.GIT_CONFIG_KEY_5).toBeUndefined()
    expect(readValidGitConfigEnvCount(daemonEnv)).toBe(1)
    expect(daemonEnv.Chrome_Crashpad_Pipe_Name).toBeUndefined()
    expect(daemonEnv.__COMPAT_LAYER).toBeUndefined()

    const localEnv = buildInheritedLocalPtyEnvironment({ stale_override: 'local-explicit' }, [
      'REMOVE_ME'
    ])
    expect(localEnv.COPILOT_MODEL).toBe('updated-model')
    expect(Object.keys(localEnv).filter((k) => k.toUpperCase() === 'STALE_OVERRIDE')).toEqual([
      'stale_override'
    ])
    expect(localEnv.stale_override).toBe('local-explicit')
    expect(localEnv.REMOVE_ME).toBeUndefined()
    expect(localEnv.Chrome_Crashpad_Pipe_Name).toBeUndefined()
    expect(localEnv.__COMPAT_LAYER).toBeUndefined()
  })

  it.skipIf(process.platform !== 'win32')(
    'reads the real Windows registry without throwing, preserves USERNAME, and leaves Path untouched',
    () => {
      const originalUser = process.env.USERNAME
      const originalPath = process.env.Path ?? process.env.PATH
      const env: NodeJS.ProcessEnv = { ...process.env }

      expect(() =>
        applyWindowsRegistryEnvironment(env, {
          platform: 'win32',
          loader: loadWindowsNativeRegistry
        })
      ).not.toThrow()
      expect(env.USERNAME).toBe(originalUser)
      expect(env.USERNAME).not.toBe('SYSTEM')
      expect(env.Path ?? env.PATH).toBe(originalPath)
    }
  )

  it('retains deletion knowledge across repeated spawns copying frozen process.env and restores on re-add', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = { USER_DROP: regSz('USER_DROP', 'old') }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))

    primeWindowsEnvironmentRegistryBaseline()

    hkcu = {}
    invalidatePersistedWindowsPathCache()
    const spawn1: NodeJS.ProcessEnv = { USER_DROP: 'old', KEEP: '1' }
    applyWindowsRegistryEnvironment(spawn1)
    expect(spawn1).toEqual({ KEEP: '1' })

    // Second spawn copies the same frozen process.env containing USER_DROP='old'.
    const spawn2: NodeJS.ProcessEnv = { USER_DROP: 'old', KEEP: '1' }
    applyWindowsRegistryEnvironment(spawn2)
    expect(spawn2).toEqual({ KEEP: '1' })

    // Re-adding the variable in the registry restores it on subsequent spawns.
    hkcu = { USER_DROP: regSz('USER_DROP', 'restored') }
    invalidatePersistedWindowsPathCache()
    const spawn3: NodeJS.ProcessEnv = { USER_DROP: 'old', KEEP: '1' }
    applyWindowsRegistryEnvironment(spawn3)
    expect(spawn3).toEqual({ USER_DROP: 'restored', KEEP: '1' })
  })

  it('does not let HKLM overwrite inherited values or emit delta updates when HKCU cannot be read', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = { SHARED: regSz('SHARED', 'from-user-initial') }
    let hklm: MockHive = { SHARED: regSz('SHARED', 'machine-old') }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hklm, hkcu }))
    primeWindowsEnvironmentRegistryBaseline()

    hklm = {
      SHARED: regSz('SHARED', 'machine'),
      ABSENT_MACHINE: regSz('ABSENT_MACHINE', 'added')
    }
    hkcu = new Error('ERROR_ACCESS_DENIED')
    invalidatePersistedWindowsPathCache()

    const env: NodeJS.ProcessEnv = { SHARED: 'from-user-inherited' }
    applyWindowsRegistryEnvironment(env)

    expect(env).toEqual({ SHARED: 'from-user-inherited', ABSENT_MACHINE: 'added' })

    const deltaEnv: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(deltaEnv, { SHARED: 'from-user-inherited' })
    expect(deltaEnv).toEqual({})
  })

  it('preserves launch-time inherited values until the persisted baseline value changes, including REG_EXPAND_SZ chains', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = {
      HTTP_PROXY: regSz('HTTP_PROXY', 'persistent'),
      BASE: regSz('BASE', 'v1'),
      DERIVED: regExpandSz('DERIVED', '%BASE%\\bin')
    }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))

    primeWindowsEnvironmentRegistryBaseline({ env: { BASE: 'v1' } })

    const unchangedSpawn: NodeJS.ProcessEnv = {
      HTTP_PROXY: 'session',
      BASE: 'v1',
      DERIVED: 'v1\\bin'
    }
    applyWindowsRegistryEnvironment(unchangedSpawn)
    expect(unchangedSpawn).toEqual({ HTTP_PROXY: 'session', BASE: 'v1', DERIVED: 'v1\\bin' })

    hkcu = {
      HTTP_PROXY: regSz('HTTP_PROXY', 'corp-v2'),
      BASE: regSz('BASE', 'v2'),
      DERIVED: regExpandSz('DERIVED', '%BASE%\\bin')
    }
    invalidatePersistedWindowsPathCache()
    const changedSpawn: NodeJS.ProcessEnv = {
      HTTP_PROXY: 'session',
      BASE: 'v1',
      DERIVED: 'v1\\bin'
    }
    applyWindowsRegistryEnvironment(changedSpawn)
    expect(changedSpawn).toEqual({ HTTP_PROXY: 'corp-v2', BASE: 'v2', DERIVED: 'v2\\bin' })
  })

  it('expands REG_EXPAND_SZ references against preserved inherited values and explicit overrides', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = { FOO: regSz('FOO', 'persistent') }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))

    primeWindowsEnvironmentRegistryBaseline()

    hkcu = {
      FOO: regSz('FOO', 'persistent'),
      BAR: regExpandSz('BAR', '%FOO%\\x')
    }
    invalidatePersistedWindowsPathCache()
    const inheritedEnv: NodeJS.ProcessEnv = { FOO: 'launch' }
    applyWindowsRegistryEnvironment(inheritedEnv)
    expect(inheritedEnv).toEqual({ FOO: 'launch', BAR: 'launch\\x' })

    const explicitOverrideEnv: NodeJS.ProcessEnv = { FOO: 'launch' }
    applyWindowsRegistryEnvironment(explicitOverrideEnv, {
      explicitEnv: { FOO: 'explicit' }
    })
    expect(explicitOverrideEnv).toEqual({ FOO: 'launch', BAR: 'explicit\\x' })
  })

  it('renames preserved inherited keys to the explicit spelling so envToDelete removes them', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('MY_VAR', 'old')
    __setWindowsEnvironmentRegistryLoaderForTests(() =>
      makeRegistry({ hkcu: { MY_VAR: regSz('MY_VAR', 'persistent') } })
    )

    primeWindowsEnvironmentRegistryBaseline()
    const unchangedLocal = buildInheritedLocalPtyEnvironment({ my_var: 'pane' }, ['my_var'])
    expect(Object.keys(unchangedLocal).filter((key) => key.toUpperCase() === 'MY_VAR')).toEqual([])

    __setWindowsEnvironmentRegistryLoaderForTests(() =>
      makeRegistry({
        hklm: { MY_VAR: regSz('MY_VAR', 'machine') },
        hkcu: new Error('ERROR_ACCESS_DENIED')
      })
    )
    const partialLocal = buildInheritedLocalPtyEnvironment({ my_var: 'pane' }, ['my_var'])
    expect(Object.keys(partialLocal).filter((key) => key.toUpperCase() === 'MY_VAR')).toEqual([])
  })

  it('ignores HKCU USERNAME while keeping other HKCU variables in full apply and delta', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = {
      USERNAME: regSz('USERNAME', 'initial-user'),
      CUSTOM_VAR: regSz('CUSTOM_VAR', 'v1')
    }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))
    primeWindowsEnvironmentRegistryBaseline()

    hkcu = {
      USERNAME: regSz('USERNAME', 'spoofed-user'),
      CUSTOM_VAR: regSz('CUSTOM_VAR', 'v2')
    }
    invalidatePersistedWindowsPathCache()

    const fullEnv: NodeJS.ProcessEnv = { USERNAME: 'real-user' }
    applyWindowsRegistryEnvironment(fullEnv)
    expect(fullEnv).toEqual({ USERNAME: 'real-user', CUSTOM_VAR: 'v2' })

    const missingEnv: NodeJS.ProcessEnv = {}
    applyWindowsRegistryEnvironment(missingEnv)
    expect(missingEnv).toEqual({ CUSTOM_VAR: 'v2' })

    const deltaEnv: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(deltaEnv, { USERNAME: 'real-user' })
    expect(deltaEnv).toEqual({ CUSTOM_VAR: 'v2' })
  })

  it('keeps the first captured baseline across re-primes and retries after an unreadable read', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = new Error('ERROR_ACCESS_DENIED')
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))

    primeWindowsEnvironmentRegistryBaseline()

    hkcu = { FOO: regSz('FOO', 'old') }
    invalidatePersistedWindowsPathCache()
    primeWindowsEnvironmentRegistryBaseline()

    hkcu = { FOO: regSz('FOO', 'new') }
    invalidatePersistedWindowsPathCache()
    primeWindowsEnvironmentRegistryBaseline()

    const fullEnv: NodeJS.ProcessEnv = { FOO: 'old' }
    applyWindowsRegistryEnvironment(fullEnv)
    expect(fullEnv.FOO).toBe('new')

    const deltaEnv: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(deltaEnv, { FOO: 'old' })
    expect(deltaEnv).toEqual({ FOO: 'new' })
  })

  it('expands delta REG_EXPAND_SZ entries against preserved inherited and explicit values', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = { FOO: regSz('FOO', 'persistent') }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))
    primeWindowsEnvironmentRegistryBaseline()

    hkcu = {
      FOO: regSz('FOO', 'persistent'),
      BAR: regExpandSz('BAR', '%FOO%\\x')
    }
    invalidatePersistedWindowsPathCache()

    const inheritedDelta: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(inheritedDelta, { FOO: 'launch' })
    expect(inheritedDelta).toEqual({ BAR: 'launch\\x' })

    const explicitDelta: Record<string, string> = { FOO: 'explicit' }
    applyWindowsRegistryEnvironmentDelta(explicitDelta, { FOO: 'launch' })
    expect(explicitDelta).toEqual({ FOO: 'explicit', BAR: 'explicit\\x' })
  })

  it('skips indexed GIT_CONFIG_* keys when computing deltas', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = {
      GIT_CONFIG_COUNT: regSz('GIT_CONFIG_COUNT', '1'),
      GIT_CONFIG_KEY_0: regSz('GIT_CONFIG_KEY_0', 'core.autocrlf'),
      GIT_CONFIG_VALUE_0: regSz('GIT_CONFIG_VALUE_0', 'true'),
      OTHER_VAR: regSz('OTHER_VAR', 'v1')
    }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))
    primeWindowsEnvironmentRegistryBaseline()

    hkcu = {
      GIT_CONFIG_COUNT: regSz('GIT_CONFIG_COUNT', '2'),
      GIT_CONFIG_KEY_0: regSz('GIT_CONFIG_KEY_0', 'core.autocrlf'),
      GIT_CONFIG_VALUE_0: regSz('GIT_CONFIG_VALUE_0', 'false'),
      GIT_CONFIG_KEY_1: regSz('GIT_CONFIG_KEY_1', 'pull.rebase'),
      GIT_CONFIG_VALUE_1: regSz('GIT_CONFIG_VALUE_1', 'true'),
      OTHER_VAR: regSz('OTHER_VAR', 'v2')
    }
    invalidatePersistedWindowsPathCache()

    const deltaEnv: Record<string, string> = {}
    applyWindowsRegistryEnvironmentDelta(deltaEnv, {})
    expect(deltaEnv).toEqual({ OTHER_VAR: 'v2' })
  })

  it('enforces envToDelete case-insensitively on win32 for differing registry key casing', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('FOO', 'old')
    let hkcu: MockHive = { Foo: regSz('Foo', 'v1') }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))
    primeWindowsEnvironmentRegistryBaseline()

    hkcu = { Foo: regSz('Foo', 'v2') }
    invalidatePersistedWindowsPathCache()

    const inherited = buildInheritedLocalPtyEnvironment(undefined, ['FOO'])
    expect(Object.keys(inherited).filter((key) => key.toUpperCase() === 'FOO')).toEqual([])

    const finalized: Record<string, string> = { Foo: 'v2', Keep: '1' }
    enforceLocalPtySpawnEnvironmentOverrides(
      { cols: 80, rows: 24, envToDelete: ['FOO'] },
      finalized
    )
    expect(finalized).toEqual({ Keep: '1' })
  })

  it('bypasses the registry hive cache in worker discovery queries', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = { Path: regSz('Path', 'C:\\old') }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))

    expect(readWindowsPathRegistry()).toEqual([
      { failed: false, value: '' },
      { failed: false, value: 'C:\\old' }
    ])

    hkcu = { Path: regSz('Path', 'C:\\new') }
    const message = await new Promise<WorkerThreadServerEvent>((resolve) => {
      const enqueue = discoveryQueue({ on: () => undefined, postMessage: (msg) => resolve(msg) })
      enqueue({
        type: 'discover',
        id: 1,
        deadlineAt: Date.now() + 5_000,
        query: { kind: 'registry' }
      })
    })

    expect(message.type).toBe('discovered')
    if (message.type !== 'discovered' || message.result?.kind !== 'registry') {
      throw new Error('Expected registry discovery result')
    }
    expect(message.result.reads).toEqual([
      { failed: false, segments: [] },
      { failed: false, segments: ['C:\\new'] }
    ])
  })

  it('preserves inherited session overrides when a key absent at startup is later added and removed', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hkcu: MockHive = {}
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hkcu }))
    primeWindowsEnvironmentRegistryBaseline({ env: { FOO: 'session' } })

    hkcu = { FOO: regSz('FOO', 'registry') }
    invalidatePersistedWindowsPathCache()
    const appliedEnv: NodeJS.ProcessEnv = { FOO: 'session' }
    applyWindowsRegistryEnvironment(appliedEnv)
    expect(appliedEnv.FOO).toBe('registry')

    hkcu = {}
    invalidatePersistedWindowsPathCache()

    const sessionEnv: NodeJS.ProcessEnv = { FOO: 'session' }
    applyWindowsRegistryEnvironment(sessionEnv)
    expect(sessionEnv.FOO).toBe('session')

    const registryEnv: NodeJS.ProcessEnv = { FOO: 'registry' }
    applyWindowsRegistryEnvironment(registryEnv)
    expect('FOO' in registryEnv).toBe(false)
  })

  it('preserves inherited REG_EXPAND_SZ values when HKLM cannot be read while still applying HKCU changes', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    let hklm: MockHive = { JAVA_OPTS: regSz('JAVA_OPTS', '-Xmx2g') }
    let hkcu: MockHive = {
      JAVA_OPTS: regExpandSz('JAVA_OPTS', '%JAVA_OPTS% -Dfoo'),
      PLAIN: regSz('PLAIN', 'v1')
    }
    __setWindowsEnvironmentRegistryLoaderForTests(() => makeRegistry({ hklm, hkcu }))
    primeWindowsEnvironmentRegistryBaseline()

    hklm = new Error('ERROR_ACCESS_DENIED')
    hkcu = {
      JAVA_OPTS: regExpandSz('JAVA_OPTS', '%JAVA_OPTS% -Dfoo'),
      PLAIN: regSz('PLAIN', 'v2'),
      HKCU_NEW: regSz('HKCU_NEW', 'added')
    }
    invalidatePersistedWindowsPathCache()

    const env: NodeJS.ProcessEnv = { JAVA_OPTS: '-Xmx2g -Dfoo', PLAIN: 'v1' }
    applyWindowsRegistryEnvironment(env)
    expect(env).toEqual({
      JAVA_OPTS: '-Xmx2g -Dfoo',
      PLAIN: 'v2',
      HKCU_NEW: 'added'
    })
  })
})
