import { access, constants, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { localPolytokenHookPath } from './polytoken-launch-roots'
import { hooksJsonErrorStatus } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import {
  type GuardedHookPublisher,
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import {
  refreshManagedScriptIfPresent,
  restoreManagedScript
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { polytokenHookScript } from './polytoken-hook-script'
import { hasCurrentPolytokenHooks, SCRIPT_NAME, updatePolytokenHooks } from './polytoken-hooks-json'

type Action = Parameters<typeof updatePolytokenHooks>[1]

function planHooks(raw: string | null, action: Action, script: string, configPath: string) {
  try {
    const { text, state, managedHooksPresent } = updatePolytokenHooks(raw, action, script)
    const status: AgentHookInstallStatus = {
      agent: 'polytoken',
      configPath,
      state,
      managedHooksPresent,
      detail: null
    }
    return { status, text }
  } catch (error) {
    return hooksJsonErrorStatus(
      'polytoken',
      configPath,
      error instanceof Error ? error.message : String(error),
      true
    )
  }
}

async function localHooks(
  action: Action,
  settings?: AgentLaunchProfileSettings
): Promise<AgentHookInstallStatus> {
  const configPath = localPolytokenHookPath(settings)
  if (!configPath) {
    return hooksJsonErrorStatus(
      'polytoken',
      homedir(),
      'Could not resolve the login shell Polytoken configuration directory'
    )
  }
  if (process.platform === 'win32') {
    return {
      agent: 'polytoken',
      state: 'skipped',
      configPath,
      managedHooksPresent: false,
      detail: 'Polytoken requires a POSIX host'
    }
  }
  return withHooksJsonPathLock(configPath, async () => {
    const raw = await readFile(configPath, 'utf8').catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    const script = getSharedManagedScriptPath(SCRIPT_NAME)
    const next = planHooks(raw, action, script, configPath)
    if (!('text' in next)) {
      return next
    }
    if (action === 'status' && next.status.state === 'installed') {
      const usable = await stat(script)
        .then(async (info) => {
          if (!info.isFile()) {
            return false
          }
          await access(script, constants.R_OK | constants.X_OK)
          return true
        })
        .catch(() => false)
      if (!usable) {
        return {
          ...next.status,
          state: 'partial',
          detail: 'Polytoken hook script is missing or not runnable'
        }
      }
    }
    if (action === 'install') {
      await restoreManagedScript(script, polytokenHookScript())
    }
    if (next.text && next.text !== raw) {
      await writeHooksJsonAsync(configPath, {}, { serialized: next.text, expectedRaw: raw })
    }
    return next.status
  })
}

export const polytokenHookService = {
  install: (settings?: AgentLaunchProfileSettings) => localHooks('install', settings),
  remove: (settings?: AgentLaunchProfileSettings) => localHooks('remove', settings),
  getStatus: (settings?: AgentLaunchProfileSettings) => localHooks('status', settings),
  async refreshManagedScripts(): Promise<void> {
    if (process.platform !== 'win32') {
      await refreshManagedScriptIfPresent(
        getSharedManagedScriptPath(SCRIPT_NAME),
        polytokenHookScript()
      )
    }
  },
  async installRemote(
    sftp: SFTPWrapper & { publishGuarded?: GuardedHookPublisher },
    home: string,
    configDir: string | undefined
  ): Promise<AgentHookInstallStatus> {
    if (!configDir || !posix.isAbsolute(configDir) || configDir.includes('\0')) {
      return hooksJsonErrorStatus(
        'polytoken',
        home,
        'Could not resolve the guest Polytoken configuration directory'
      )
    }
    const configPath = posix.join(configDir, 'hooks.json')
    const script = posix.join(home, '.orca', 'agent-hooks', SCRIPT_NAME)
    const raw = await readTextFileRemote(sftp, configPath)
    const next = planHooks(raw, 'install', script, configPath)
    if (!('text' in next)) {
      return next
    }
    await writeManagedScriptRemote(sftp, script, polytokenHookScript())
    if (sftp.publishGuarded && raw !== null) {
      if (hasCurrentPolytokenHooks(raw, script)) {
        return next.status
      }
      const template = posix.join(home, '.orca', 'agent-hooks', 'polytoken-hooks.json')
      const managed = updatePolytokenHooks(null, 'install', script).text
      const ready = await writeTextFileRemoteAtomic(sftp, template, managed, {
        computedFrom: null,
        publish: sftp.publishGuarded
      })
      return hooksJsonErrorStatus(
        'polytoken',
        configPath,
        ready
          ? `Existing WSL hooks left unchanged. Merge the Orca entries from ${template} into ${configPath}, then retry.`
          : `Existing WSL hooks left unchanged. Review the conflicting template at ${template} before retrying.`
      )
    }
    if (
      !(await writeTextFileRemoteAtomic(sftp, configPath, next.text, {
        computedFrom: raw,
        publish: sftp.publishGuarded
      }))
    ) {
      return hooksJsonErrorStatus(
        'polytoken',
        configPath,
        'Polytoken hooks changed during installation'
      )
    }
    return next.status
  }
}
