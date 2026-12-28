import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as HooksJsonWrite from '../../agent-hooks/installation/configuration/hooks-json-write'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'

const hooksState: {
  homedir: string
  beforeHooksWrite: null | ((configPath: string) => void)
} = vi.hoisted(() => ({
  homedir: '',
  beforeHooksWrite: null
}))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: () => hooksState.homedir }
})

vi.mock('../../agent-hooks/installation/configuration/hooks-json-write', async (importOriginal) => {
  const actual = await importOriginal<typeof HooksJsonWrite>()
  return {
    ...actual,
    writeHooksJson: (
      configPath: string,
      config: Record<string, unknown>,
      options?: Parameters<typeof actual.writeHooksJson>[2]
    ) => {
      const hook = hooksState.beforeHooksWrite
      if (hook) {
        hook(configPath)
      }
      return actual.writeHooksJson(configPath, config, options)
    }
  }
})

import { ClaudeHookService } from '../hook-service'
import { serializeClaudeAgentViewConfig } from '../agent-view/agent-view-config-lock'
import { CLAUDE_HOOK_SETTINGS, getStatusLineInstallMarkerPath } from './hook-settings'

let root = ''
let home = ''

function injectSentinel(
  path: string,
  extra: Record<string, unknown> = {},
  dropKeys: string[] = []
) {
  const base = existsSync(path) ? parseJsonWithoutByteOrderMark(readFileSync(path, 'utf-8')) : {}
  const next: Record<string, unknown> =
    base && typeof base === 'object' && !Array.isArray(base)
      ? { ...base, ...extra, sentinel_race: 'kept' }
      : { ...extra, sentinel_race: 'kept' }
  for (const key of dropKeys) {
    delete next[key]
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`)
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

function makeFakeSftp(initialFiles: Record<string, string>, onFirstConfigWrite?: () => void) {
  const files = new Map(Object.entries(initialFiles))
  const dirs = new Set<string>(['/', '/home/user'])
  let injected = false
  const noEnt = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: 2 })
  const eExist = (path: string) => Object.assign(new Error(`EEXIST: ${path}`), { code: 4 })
  const sftp = {
    readFile: (path: string, _enc: string, cb: (err: unknown, data?: string) => void) => {
      const value = files.get(path)
      if (value === undefined) {
        cb(noEnt(path))
        return
      }
      cb(null, value)
    },
    writeFile: (path: string, content: string, _opts: unknown, cb: (err: unknown) => void) => {
      files.set(path, content)
      cb(null)
    },
    stat: (
      path: string,
      cb: (
        err: unknown,
        stats?: { mode: number; isDirectory: () => boolean; isSymbolicLink: () => boolean }
      ) => void
    ) => {
      if (files.has(path) || dirs.has(path)) {
        const isDir = !files.has(path)
        cb(null, {
          mode: isDir ? 0o040700 : 0o100600,
          isDirectory: () => isDir,
          isSymbolicLink: () => false
        })
        return
      }
      cb(noEnt(path))
    },
    lstat: (
      path: string,
      cb: (
        err: unknown,
        stats?: { mode: number; isDirectory: () => boolean; isSymbolicLink: () => boolean }
      ) => void
    ) => {
      if (files.has(path) || dirs.has(path)) {
        const isDir = !files.has(path)
        cb(null, {
          mode: isDir ? 0o040700 : 0o100600,
          isDirectory: () => isDir,
          isSymbolicLink: () => false
        })
        return
      }
      cb(noEnt(path))
    },
    chmod: (path: string, _mode: number, cb: (err: unknown) => void) => {
      if (!injected && path.includes('/.claude/') && path.endsWith('.tmp')) {
        injected = true
        onFirstConfigWrite?.()
      }
      cb(null)
    },
    mkdir: (path: string, cb: (err: unknown) => void) => {
      if (dirs.has(path)) {
        cb(eExist(path))
        return
      }
      dirs.add(path)
      cb(null)
    },
    rename: (src: string, dst: string, cb: (err: unknown) => void) => {
      const value = files.get(src)
      if (value === undefined) {
        cb(noEnt(src))
        return
      }
      files.set(dst, value)
      files.delete(src)
      cb(null)
    },
    unlink: (path: string, cb: (err: unknown) => void) => {
      files.delete(path)
      cb(null)
    }
  }
  return {
    files,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake implementing only the SFTPWrapper methods exercised by installRemote.
    sftp: sftp as unknown as SFTPWrapper
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-claude-hook-cas-'))
  home = join(root, 'home')
  mkdirSync(home)
  hooksState.homedir = home
  hooksState.beforeHooksWrite = null
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'userData'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  setAppEnvironment({
    getPath: () => join(root, 'userData'),
    getAppPath: () => join(root, 'app'),
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(() => {
  hooksState.beforeHooksWrite = null
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('ClaudeHookService CAS retries (#18092)', () => {
  it('preserves concurrent edits across local install, statusLine retire, local remove, and remote install', async () => {
    const service = new ClaudeHookService()
    const configPath = service.getStatus().configPath
    const markerPath = getStatusLineInstallMarkerPath(CLAUDE_HOOK_SETTINGS)
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(configPath, '{"existing":true}\n')

    let installInjected = false
    let markerExistedOnFailedAttempt = false
    hooksState.beforeHooksWrite = (target) => {
      if (target === configPath && !installInjected) {
        installInjected = true
        markerExistedOnFailedAttempt = existsSync(markerPath)
        injectSentinel(configPath)
      }
    }
    expect((await service.install({ claudeVersion: '2.1.300' })).state).toBe('installed')
    expect(installInjected).toBe(true)
    expect(markerExistedOnFailedAttempt).toBe(false)
    expect(existsSync(markerPath)).toBe(true)
    expect(readJson(configPath)).toMatchObject({
      sentinel_race: 'kept',
      existing: true
    })
    expect(readJson(configPath).hooks).toBeTruthy()
    expect(readJson(configPath).statusLine).toBeTruthy()

    // Retire attempt 1 sees managed statusLine, then a concurrent edit removes it before CAS commit.
    let retireInjected = false
    hooksState.beforeHooksWrite = (target) => {
      if (target === configPath && !retireInjected) {
        retireInjected = true
        injectSentinel(configPath, { after_retire_race: true }, ['statusLine'])
      }
    }
    expect((await service.install({ claudeVersion: '1.0.63' })).state).toBe('installed')
    expect(retireInjected).toBe(true)
    expect(existsSync(markerPath)).toBe(false)
    expect(readJson(configPath)).toMatchObject({
      sentinel_race: 'kept',
      after_retire_race: true
    })
    expect(readJson(configPath).statusLine).toBeUndefined()

    let removeInjected = false
    hooksState.beforeHooksWrite = (target) => {
      if (target === configPath && !removeInjected) {
        removeInjected = true
        injectSentinel(configPath, { after_remove_race: true })
      }
    }
    const account = join(root, 'userData', 'claude-profiles', 'work', 'home', 'settings.json')
    mkdirSync(dirname(account), { recursive: true })
    const snapshot = readJson(configPath)
    writeFileSync(account, JSON.stringify(snapshot))
    // The copy already read the old hooks, but has yet to publish the new preference.
    const publish = Promise.withResolvers<void>()
    const copying = serializeClaudeAgentViewConfig(account, async () => {
      await publish.promise
      writeFileSync(account, JSON.stringify({ ...snapshot, theme: 'dark' }))
    })
    const removing = service.remove()
    publish.resolve()
    await copying
    expect((await removing).state).toBe('not_installed')
    expect(readJson(account).hooks).toEqual({})
    expect(readJson(account).theme).toBe('dark')
    expect(removeInjected).toBe(true)
    expect(readJson(configPath)).toMatchObject({
      sentinel_race: 'kept',
      after_remove_race: true
    })

    const remoteConfigPath = '/home/user/.claude/settings.json'
    const remote = makeFakeSftp({ [remoteConfigPath]: '{"remoteExisting":true}\n' }, () => {
      remote.files.set(remoteConfigPath, '{"remoteExisting":true,"sentinel_race":"kept"}\n')
    })
    const status = await service.installRemote(remote.sftp, '/home/user')
    expect(status.state).toBe('installed')
    const remoteFinal = JSON.parse(remote.files.get(remoteConfigPath) ?? '{}')
    expect(remoteFinal).toMatchObject({
      remoteExisting: true,
      sentinel_race: 'kept'
    })
    expect(remoteFinal.hooks).toBeTruthy()
  })
})
