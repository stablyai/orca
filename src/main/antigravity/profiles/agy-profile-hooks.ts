import type { ProfileAccounts } from './antigravity-profile-metadata'
import assert from 'node:assert/strict'
import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { AgentHookInstallStatus as Status } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import * as durable from '../../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateEntry, readPrivateBytes } from '../antigravity-private-file'
import { getAntigravityManagedCommand, getAntigravityManagedScriptPath } from '../hook-command'
import type { AntigravityHookService as Hooks } from '../hook-service'
import {
  createTuiStateInstaller,
  removeLocalAntigravityTuiStateSettings
} from '../tui-state-settings'
import { parseTree } from 'jsonc-parser'
import { refreshAntigravityHookEntries } from '../hook-entry-refresh'
import * as bundle from '../hooks-json-bundle'
import * as paths from './antigravity-profile-paths'
type Install = ReturnType<typeof createTuiStateInstaller>
type Mode = 'status' | 'install' | 'remove' | 'refresh'
type Verified = { status: Status; key?: string }
export const verified = new Map<string, Verified>()
let desired: Mode = 'refresh'
const hookPath = (dir: string) => join(dir, 'config', 'hooks.json')
function missing(dir: string): Status {
  const configPath = dir ? hookPath(dir) : ''
  const state = 'not_installed'
  return { agent: 'antigravity', state, managedHooksPresent: false, configPath, detail: null }
}
function profileHookStatus(host?: Status): Status {
  const statuses = Array.from(verified.values(), (v) => v.status)
  if (host) {
    if (!statuses.length) {
      return host
    }
    statuses.unshift(host)
  }
  const first = statuses[0] ?? missing('')
  const error = statuses.find((s) => s.state === 'error')
  const mixed = statuses.some((s) => s.state !== first.state)
  return {
    ...first,
    state: error ? 'error' : mixed ? 'partial' : first.state,
    detail: error?.detail ?? (mixed ? 'Hooks differ across Antigravity profiles.' : first.detail),
    managedHooksPresent: statuses.some((s) => s.managedHooksPresent),
    additionalConfigPaths: statuses.slice(1).map((s) => s.configPath)
  }
}
const stamp = (e?: BigIntStats) => e && [e.dev, e.ino, e.mtimeNs, e.ctimeNs, e.size].join('-')
const command = (event: Parameters<typeof getAntigravityManagedCommand>[1]) =>
  getAntigravityManagedCommand(getAntigravityManagedScriptPath(), event)
export function createProfileHooks(configStatus: typeof Hooks.configStatus) {
  function plan(dir: string, raw: string, mode: Mode) {
    const config = parseHooksJsonText(raw)
    assert(config, 'Could not parse Antigravity profile hooks.')
    const tree = parseTree(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
    const status = configStatus(hookPath(dir), { config, raw }, tree)
    const timeout = bundle.getAntigravityDefaultTimeoutSeconds()
    let next = raw
    if (mode === 'refresh') {
      next = refreshAntigravityHookEntries(raw, command, timeout, tree)
    } else if (mode === 'remove' && bundle.removeInstalledConfig(config, raw)) {
      next = JSON.stringify(config, null, 2)
    } else if (mode === 'install' && status.state !== 'installed') {
      const matcher = bundle.createAntigravityManagedCommandMatcher()
      bundle.buildInstalledConfig(config, command, matcher, timeout, raw)
      next = JSON.stringify(config, null, 2)
    }
    return { status, next }
  }
  async function update(
    data: string,
    dir: string,
    mode: Mode,
    current: () => boolean,
    install: Install
  ) {
    const identity = await paths.profileDirectoryIdentity(dir)
    await paths.requireAntigravityProfile(data, basename(dir), homedir())
    const verifyHome = async (path: string) => {
      const { dev, ino, birthtimeNs } = await stat(path, { bigint: true })
      assert.equal([dev, ino, birthtimeNs].join('-'), identity)
      assert.equal(await paths.profileDirectoryIdentity(dir), identity)
    }
    const options = { create: mode === 'install', rejectLinks: true }
    if (mode === 'install' || mode === 'remove') {
      const app = await openPinnedSubdirectory(
        dir,
        [paths.ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME],
        options,
        verifyHome
      )
      if (app) {
        try {
          await app.assertStillContained()
          const settingsPath = join(app.dirPath, 'settings.json')
          const markerPath = join(app.dirPath, 'antigravity-tui-state.installed')
          if (mode === 'install') {
            await install({
              settingsPath,
              markerPath,
              shouldContinue: current
            })
          } else if (current()) {
            await removeLocalAntigravityTuiStateSettings(settingsPath, markerPath)
          }
        } finally {
          await app.close()
        }
      }
    }
    const pinned = await openPinnedSubdirectory(dir, ['config'], options, verifyHome)
    if (!pinned) {
      return { status: missing(dir) }
    }
    try {
      const file = join(pinned.dirPath, 'hooks.json')
      const parent = await stat(pinned.dirPath, { bigint: true })
      const verify = async () => {
        await pinned.assertStillContained()
        const actual = await privateEntry(join(dir, 'config'))
        assert(actual?.isDirectory() && actual.dev === parent.dev && actual.ino === parent.ino)
        assert.equal(await paths.profileDirectoryIdentity(dir), identity)
      }
      await verify()
      const entry = await privateEntry(file)
      if (!entry && mode !== 'install') {
        return { status: missing(dir) }
      }
      const profileStamp = stamp(await privateEntry(dir))
      const key = [profileStamp, stamp(parent), stamp(entry)].join(':')
      const cached = verified.get(dir)
      const installed = mode === 'install' && cached?.status.state === 'installed'
      if (cached?.key === key && (mode === 'status' || installed)) {
        return cached
      }
      const raw = entry ? (await readPrivateBytes(file, entry, 4 * 1024 * 1024)).toString() : '{}'
      const { next, status: before } = plan(dir, raw, mode)
      if (next === raw) {
        return { key, status: before }
      }
      await verify()
      const valid = async () => {
        await verify()
        assert.equal(stamp(await privateEntry(dir)), profileStamp)
        assert.equal(stamp(await privateEntry(file)), stamp(entry))
        return current()
      }
      const temp = durable.durableWriteTempPath(file)
      const published = await durable.writeFileDurableIfCurrent(temp, file, next, valid, 0o600)
      if (!published) {
        return { status: missing(dir) }
      }
      await verify()
      const after = await privateEntry(file)
      assert(after && (await readPrivateBytes(file, after, 4 * 1024 * 1024)).toString() === next)
      return { status: plan(dir, next, 'status').status }
    } finally {
      await pinned.close()
    }
  }
  async function reconcileOne(
    data: string,
    dir: string,
    mode: Mode,
    current: () => boolean,
    install: Install
  ) {
    try {
      const result = await update(data, dir, mode, current, install)
      if (current()) {
        verified.set(dir, result)
      }
    } catch (error) {
      const detail = 'Could not verify Antigravity profile hooks.'
      verified.set(dir, { status: { ...missing(dir), state: 'error', detail } })
      throw error
    }
  }
  async function reconcile(
    mode: Mode,
    options: {
      host?: Status | Promise<Status>
      shouldContinue?: () => boolean
      install?: Install
    } = {}
  ) {
    const { host, shouldContinue = () => true, install = createTuiStateInstaller() } = options
    if (mode === 'install' || mode === 'remove') {
      desired = mode
    }
    let status: Status | undefined
    let failure: { error: unknown } | undefined
    try {
      status = await host
    } catch (error) {
      failure = { error }
    }
    const current = () =>
      shouldContinue() && (mode === 'status' || mode === 'refresh' || mode === desired)
    const { profileAccounts } = await import('./antigravity-profile-accounts.js')
    const data = getProfileUserDataPath()
    const store = profileAccounts(data)
    let state: ProfileAccounts | null
    try {
      state = mode === 'status' ? await store.load() : await store.read()
    } catch (cause) {
      verified.clear()
      if (failure) {
        throw failure.error
      }
      if (mode === 'install' || mode === 'remove') {
        throw new Error('Could not update hooks for saved Antigravity accounts. Try again.', {
          cause
        })
      }
      const result = status ?? missing('')
      return { ...result, detail: result.detail ?? 'Could not check saved Antigravity accounts.' }
    }
    const active = state?.accounts.filter(
      (row) => !row.pending && !row.needsReauth && !row.retiring
    )
    const live = new Set(active?.map((row) => paths.antigravityProfileDir(data, row.id)))
    for (const dir of verified.keys()) {
      if (!live.has(dir)) {
        verified.delete(dir)
      }
    }
    for (const dir of live) {
      if (!current()) {
        break
      }
      try {
        const run = () => reconcileOne(data, dir, mode, current, install)
        await (mode === 'status' ? run() : paths.withAntigravityProfileLock(dir, run))
      } catch (error) {
        if (mode !== 'status') {
          failure ??= { error }
        }
      }
    }
    if (failure) {
      throw failure.error
    }
    return profileHookStatus(status)
  }
  // The login transaction already holds this profile's lock.
  async function afterLogin(data: string, dir: string) {
    const mode = desired
    await reconcileOne(data, dir, mode, () => mode === desired, createTuiStateInstaller())
  }
  return { reconcile, afterLogin }
}
