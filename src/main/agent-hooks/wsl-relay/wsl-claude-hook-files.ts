import { posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { ClaudeHookService } from '../../claude/hook-service'
import { claudeProfileMarkerPath } from '../../claude-accounts/profiles/claude-profile-paths'
import {
  wslClaudeProfile,
  wslClaudeProfilesDir
} from '../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import {
  readHooksJsonRemoteWithRaw,
  writeHooksJsonRemote
} from '../installation/configuration/hooks-json-remote'
import { isPlainObject } from '../installation/configuration/hooks-json-read'
import {
  listRemoteDirectory,
  readTextFileRemote
} from '../installation/remote/hook-text-files-remote'
import { isNoEntryError, unlink } from '../installation/remote/hook-sftp-operations'
import { createWslHookSftpAdapter, resolveWslHookConfigPath } from './wsl-hook-fs-adapter'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'

async function ownedClaudeProfileSettings(
  sftp: SFTPWrapper,
  home: string,
  distro: string
): Promise<string[]> {
  const ids = (await listRemoteDirectory(sftp, wslClaudeProfilesDir(home))) ?? []
  const settings = await Promise.all(
    ids
      .filter((id) => /^[a-zA-Z0-9_-]+$/.test(id))
      .map(async (id) => {
        const { profile } = wslClaudeProfile(home, distro, id)
        const raw = await readTextFileRemote(sftp, claudeProfileMarkerPath(profile))
        if (raw === null) {
          return null
        }
        const marker: unknown = JSON.parse(raw)
        return isPlainObject(marker) &&
          marker.version === profile.version &&
          marker.accountId === id &&
          marker.runtime === 'wsl' &&
          typeof marker.distro === 'string' &&
          wslHookRelayStateKey(marker.distro) === wslHookRelayStateKey(distro)
          ? posix.join(profile.home, 'settings.json')
          : null
      })
  )
  return settings.filter((path) => path !== null)
}

async function stripRemoteFile(
  sftp: SFTPWrapper,
  mux: SshChannelMultiplexer,
  service: ClaudeHookService,
  path: string,
  scriptName: string,
  remove: boolean
): Promise<{ present: boolean; referencesScript: boolean }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = remove ? await resolveWslHookConfigPath(mux, path) : path
    if (target === null) {
      return { present: false, referencesScript: false }
    }
    const { raw, config } = await readHooksJsonRemoteWithRaw(sftp, target)
    if (!config) {
      throw new Error(`Could not read hook settings in ${path}`)
    }
    const stripped = service.remote.strip(config)
    if (!stripped.changed) {
      return { present: false, referencesScript: raw?.includes(scriptName) ?? false }
    }
    if (!remove) {
      return { present: true, referencesScript: true }
    }
    if (raw === null) {
      continue
    }
    const edit = createWslHookSftpAdapter(mux, { path, target, contents: raw })
    // Read back before deleting a launcher a settings file might still call.
    await writeHooksJsonRemote(edit, target, stripped.config, { computedFrom: raw })
  }
  throw new Error(`Hook settings kept changing in ${path}`)
}

export async function accessWslClaudeHookFiles(options: {
  mux: SshChannelMultiplexer
  home: string
  distro: string
  service: ClaudeHookService
  includeProfiles: boolean
  remove: boolean
}): Promise<{ pathsWithHooks: string[] }> {
  const { mux, home, distro, service, includeProfiles, remove } = options
  const sftp = createWslHookSftpAdapter(mux)
  const resolve = (path: string): Promise<string | null> => resolveWslHookConfigPath(mux, path)
  const { configPath, scriptPath } = service.remote.paths(home)
  const scriptName = posix.basename(scriptPath)
  // Strip the default first. A provisioned profile takes new defaults from it.
  const primary = await stripRemoteFile(sftp, mux, service, configPath, scriptName, remove)
  const profilePaths = includeProfiles ? await ownedClaudeProfileSettings(sftp, home, distro) : []
  const profiles = await Promise.allSettled(
    profilePaths.map((path) => stripRemoteFile(sftp, mux, service, path, scriptName, remove))
  )
  const pathsWithHooks = primary.present ? [configPath] : []
  let referencesScript = primary.referencesScript
  for (const [index, result] of profiles.entries()) {
    if (result.status === 'rejected') {
      throw result.reason
    }
    referencesScript ||= result.value.referencesScript
    if (result.value.present) {
      pathsWithHooks.push(profilePaths[index])
    }
  }
  if (remove && !referencesScript && (await resolve(scriptPath)) === scriptPath) {
    const contents = await readTextFileRemote(sftp, scriptPath)
    if (contents !== null && service.remote.ownsScript(contents)) {
      await unlink(sftp, scriptPath).catch((error: unknown) => {
        if (!isNoEntryError(error)) {
          throw error
        }
      })
    }
  }
  return { pathsWithHooks }
}
