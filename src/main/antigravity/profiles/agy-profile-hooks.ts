import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateEntry, readPrivateBytes } from '../antigravity-private-file'
import { getAntigravityManagedCommand, getAntigravityManagedScriptPath } from '../hook-command'
import { refreshAntigravityHookEntries } from '../hook-entry-refresh'
import * as bundle from '../hooks-json-bundle'
import * as paths from './antigravity-profile-paths'

type Mode = 'install' | 'remove' | 'refresh'
let desired: Mode = 'refresh'
let status: AgentHookInstallStatus = {
  agent: 'antigravity',
  state: 'not_installed',
  managedHooksPresent: false,
  configPath: '',
  detail: null
}
export const profileHookStatus = () => status

async function update(dir: string, mode: Mode, current: () => boolean) {
  const pinned = await openPinnedSubdirectory(dir, ['config'], {
    create: mode === 'install',
    rejectLinks: true
  })
  if (!pinned) {
    return
  }
  try {
    const file = join(pinned.dirPath, 'hooks.json')
    const entry = await privateEntry(file)
    if (!entry && mode !== 'install') {
      return
    }
    const raw = entry ? (await readPrivateBytes(file, entry, 4 * 1024 * 1024)).toString() : '{}'
    const config = parseHooksJsonText(raw)
    if (!config) {
      throw new Error('Could not parse Antigravity profile hooks.')
    }
    const timeout = bundle.getAntigravityDefaultTimeoutSeconds()
    const command = (event: Parameters<typeof getAntigravityManagedCommand>[1]) =>
      getAntigravityManagedCommand(getAntigravityManagedScriptPath(), event)
    if (mode === 'install') {
      bundle.buildInstalledConfig(
        config,
        command,
        bundle.createAntigravityManagedCommandMatcher(),
        timeout,
        raw
      )
    }
    if (mode === 'remove' && !bundle.removeInstalledConfig(config, raw)) {
      return
    }
    const next =
      mode === 'refresh'
        ? refreshAntigravityHookEntries(raw, command, timeout)
        : JSON.stringify(config, null, 2)
    await pinned.assertStillContained()
    if (next !== raw && current()) {
      await writeFileDurable(durableWriteTempPath(file), file, next, 0o600)
    }
  } finally {
    await pinned.close()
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
  const files: string[] = []
  for (const row of state.accounts) {
    if (row.needsReauth || !current()) {
      continue
    }
    const dir = paths.antigravityProfileDir(data, row.id)
    await paths.withAntigravityProfileLock(dir, async () => {
      await paths.requireAntigravityProfile(data, row.id, homedir())
      await update(dir, mode, current)
    })
    files.push(join(dir, 'config', 'hooks.json'))
  }
  if (current() && mode !== 'refresh') {
    const installed = mode === 'install' && files.length > 0
    status = {
      ...status,
      configPath: files[0] ?? '',
      additionalConfigPaths: files.slice(1),
      state: installed ? 'installed' : 'not_installed',
      managedHooksPresent: installed
    }
  }
  return status
}

export async function prepareProfileHooks(dir: string) {
  if (desired !== 'refresh') {
    await update(dir, desired, () => true)
  }
}
