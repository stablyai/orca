import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { AgentHookInstallStatus as Status } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateEntry, readPrivateBytes } from '../antigravity-private-file'
import { getAntigravityManagedCommand, getAntigravityManagedScriptPath } from '../hook-command'
import { hookConfigStatus } from '../hook-config-status'
import { refreshAntigravityHookEntries } from '../hook-entry-refresh'
import * as bundle from '../hooks-json-bundle'
import * as paths from './antigravity-profile-paths'

type Mode = 'install' | 'remove' | 'refresh'
type Verified = { status: Status; key?: string; install?: string }
const verified = new Map<string, Verified>()
export function forgetProfileHooks(dir: string) {
  verified.delete(dir)
}
let desired: Mode = 'refresh'
const configPath = (dir: string) => join(dir, 'config', 'hooks.json')
const missing = (dir: string): Status => ({
  agent: 'antigravity',
  state: 'not_installed',
  managedHooksPresent: false,
  configPath: dir ? configPath(dir) : '',
  detail: null
})

export function profileHookStatus(): Status {
  const statuses = Array.from(verified.values(), (v) => v.status)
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

function plan(dir: string, raw: string, mode: Mode) {
  const config = parseHooksJsonText(raw)
  if (!config) {
    throw new Error('Could not parse Antigravity profile hooks.')
  }
  const status = hookConfigStatus(configPath(dir), { config, raw })
  const timeout = bundle.getAntigravityDefaultTimeoutSeconds()
  if (mode === 'remove') {
    return {
      status,
      next: bundle.removeInstalledConfig(config, raw) ? JSON.stringify(config, null, 2) : raw
    }
  }
  if (mode === 'refresh') {
    const next = refreshAntigravityHookEntries(raw, command, timeout)
    if (next !== raw) {
      return { status, next }
    }
  }
  if (status.state === 'installed') {
    return { status, next: raw }
  }
  bundle.buildInstalledConfig(
    config,
    command,
    bundle.createAntigravityManagedCommandMatcher(),
    timeout,
    raw
  )
  const install = JSON.stringify(config, null, 2)
  return { status, next: mode === 'install' ? install : raw, install }
}

async function update(
  data: string,
  dir: string,
  mode: Mode,
  current: () => boolean
): Promise<Verified> {
  const identity = await paths.profileDirectoryIdentity(dir)
  await paths.requireAntigravityProfile(data, basename(dir), homedir())
  const pinned = await openPinnedSubdirectory(dir, ['config'], {
    create: mode === 'install',
    rejectLinks: true,
    verifyHome: async (path) => {
      const { dev, ino, birthtimeNs } = await stat(path, { bigint: true })
      if (
        [dev, ino, birthtimeNs].join('-') !== identity ||
        (await paths.profileDirectoryIdentity(dir)) !== identity
      ) {
        throw new Error('Antigravity profile changed.')
      }
    }
  })
  if (!pinned) {
    return { status: missing(dir) }
  }
  try {
    const file = join(pinned.dirPath, 'hooks.json')
    const parent = await stat(pinned.dirPath, { bigint: true })
    const verify = async () => {
      await pinned.assertStillContained()
      const actual = await privateEntry(join(dir, 'config'))
      if (
        !actual?.isDirectory() ||
        actual.dev !== parent.dev ||
        actual.ino !== parent.ino ||
        (await paths.profileDirectoryIdentity(dir)) !== identity
      ) {
        throw new Error('Antigravity profile changed.')
      }
    }
    await verify()
    const entry = await privateEntry(file)
    if (!entry && mode !== 'install') {
      return { status: missing(dir) }
    }
    const profileStamp = stamp(await privateEntry(dir))
    const key = [profileStamp, stamp(parent), stamp(entry)].join(':')
    const cached = mode === 'install' && verified.get(dir)
    let next: string
    if (cached && cached.key === key) {
      if (!cached.install) {
        return { status: cached.status }
      }
      next = cached.install
    } else {
      const raw = entry ? (await readPrivateBytes(file, entry, 4 * 1024 * 1024)).toString() : '{}'
      const edit = plan(dir, raw, mode)
      if (edit.next === raw) {
        return mode === 'refresh'
          ? { key, status: edit.status, install: edit.install }
          : { status: edit.status }
      }
      next = edit.next
    }
    await verify()
    const published = await writeFileDurableIfCurrent(
      durableWriteTempPath(file),
      file,
      next,
      async () => {
        await verify()
        if (
          stamp(await privateEntry(dir)) !== profileStamp ||
          stamp(await privateEntry(file)) !== stamp(entry)
        ) {
          throw new Error('Antigravity hooks changed during reconciliation.')
        }
        return current()
      },
      0o600
    )
    if (!published) {
      return { status: missing(dir) }
    }
    await verify()
    const after = await privateEntry(file)
    if (!after || (await readPrivateBytes(file, after, 4 * 1024 * 1024)).toString() !== next) {
      throw new Error('Antigravity hook publication changed.')
    }
    const status = hookConfigStatus(configPath(dir), {
      config: parseHooksJsonText(next),
      raw: next
    })
    return { status }
  } finally {
    await pinned.close()
  }
}

async function reconcileOne(data: string, dir: string, mode: Mode, current: () => boolean) {
  try {
    const result = await update(data, dir, mode, current)
    if (current()) {
      verified.set(dir, result)
    }
  } catch (error) {
    verified.set(dir, {
      status: {
        ...missing(dir),
        state: 'error',
        detail: 'Could not verify Antigravity profile hooks.'
      }
    })
    throw error
  }
}

export async function reconcileProfileHooks(mode: Mode, shouldContinue = () => true) {
  if (mode !== 'refresh') {
    desired = mode
  }
  const current = () => shouldContinue() && (mode === 'refresh' || mode === desired)
  const { profileAccounts } = await import('./antigravity-profile-accounts.js')
  const data = getProfileUserDataPath()
  const state = await profileAccounts(data).read()
  const live = new Set(
    state.accounts
      .filter((row) => !row.needsReauth && !row.retiring)
      .map((row) => paths.antigravityProfileDir(data, row.id))
  )
  for (const dir of verified.keys()) {
    if (!live.has(dir)) {
      verified.delete(dir)
    }
  }
  const errors: unknown[] = []
  for (const dir of live) {
    if (!current()) {
      break
    }
    try {
      await paths.withAntigravityProfileLock(dir, () => reconcileOne(data, dir, mode, current))
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length) {
    throw new AggregateError(errors, 'Could not reconcile Antigravity profile hooks.')
  }
  return profileHookStatus()
}

// The login transaction already holds this profile's lock.
export async function profileHooksAfterLogin(data: string, dir: string) {
  const mode = desired
  await reconcileOne(data, dir, mode, () => mode === desired)
}
