import type { SFTPWrapper } from 'ssh2'
import { applyCodaManagedHooks, parseCodaHooksTable } from './hook-config'
import {
  CODA_HOOK_EVENTS,
  getCodaPosixManagedScriptFileName,
  getCodaRemoteConfigPath
} from './hook-settings'
import { getManagedScript } from './hook-service'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'

/** Remote hook execution assumes POSIX; Windows remotes are unsupported. */
export async function installCodaHooksRemote(
  sftp: SFTPWrapper,
  remoteHome: string,
  getManagedCommand: (scriptPath: string) => string
): Promise<AgentHookInstallStatus> {
  const remoteConfigPath = getCodaRemoteConfigPath(remoteHome)
  const remoteScriptFileName = getCodaPosixManagedScriptFileName()
  const remoteScriptPath = `${remoteHome.replace(/\/+$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
  try {
    const body = await readTextFileRemote(sftp, remoteConfigPath)
    // An absent file is a fresh install, not a parse failure; malformed content still errors.
    const content = body ?? '{}'
    const parsed = parseCodaHooksTable(content)
    if (parsed === null) {
      return {
        agent: 'coda',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: 'Could not parse remote coda settings.json hooks'
      }
    }
    // Publish the script before config so interrupted installs cannot reference a missing file.
    await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
    const edited = applyCodaManagedHooks(
      content,
      CODA_HOOK_EVENTS,
      getManagedCommand(remoteScriptPath)
    )
    // computedFrom rejects the write when the user saved settings.json while we published.
    const published = await writeTextFileRemoteAtomic(sftp, remoteConfigPath, edited.content, {
      computedFrom: body
    })
    if (!published) {
      return {
        agent: 'coda',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: 'Remote coda settings.json changed during install; retry'
      }
    }
    // A skipped malformed event is user data we did not install into, so the install is incomplete.
    // Preserved user-owned handlers are informational: every managed hook was installed.
    const detailParts = [
      edited.userOwnedEvents.length > 0 &&
        `User-owned hooks kept for events: ${edited.userOwnedEvents.join(', ')}`,
      edited.skippedMalformedEvents.length > 0 &&
        `Malformed events skipped: ${edited.skippedMalformedEvents.join(', ')}`
    ].filter(Boolean)
    return {
      agent: 'coda',
      state: edited.skippedMalformedEvents.length > 0 ? 'partial' : 'installed',
      configPath: remoteConfigPath,
      managedHooksPresent: true,
      detail: detailParts.length > 0 ? detailParts.join('; ') : null
    }
  } catch (error) {
    return {
      agent: 'coda',
      state: 'error',
      configPath: remoteConfigPath,
      managedHooksPresent: false,
      detail: error instanceof Error ? error.message : String(error)
    }
  }
}
