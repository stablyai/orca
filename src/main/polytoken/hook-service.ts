import { access, constants, readFile, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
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
import { ensurePolytokenProfile } from '../agent-hooks/installation/agent-home-login-shell'
import {
  skippedStatus,
  errorStatus
} from '../agent-hooks/installation/managed-agent-hook-status-report'
import { restoreManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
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

function manualMerge(configPath: string, template: string, ready: boolean) {
  return hooksJsonErrorStatus(
    'polytoken',
    configPath,
    ready
      ? `Existing hooks left unchanged. Merge the Orca entries from ${template} into ${configPath}, then retry.`
      : `Move the conflicting template at ${template} aside and retry setup before merging.`
  )
}

async function readOptional(path: string) {
  return readFile(path, 'utf8').catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
}

async function localHooks(
  action: Action,
  settings?: AgentLaunchProfileSettings,
  shouldContinue?: () => boolean
): Promise<AgentHookInstallStatus> {
  if (process.platform === 'win32') {
    return {
      agent: 'polytoken',
      state: 'skipped',
      configPath: '',
      managedHooksPresent: false,
      detail: 'Polytoken requires a POSIX host'
    }
  }
  await ensurePolytokenProfile()
  const configPath = localPolytokenHookPath(settings)
  const script = getSharedManagedScriptPath(SCRIPT_NAME)
  const cancelled = () =>
    skippedStatus('polytoken', 'hooks_disabled', 'Hook installation cancelled.')
  return withHooksJsonPathLock<AgentHookInstallStatus>(script, async () => {
    // The guarded registrations become no-ops across all profiles without modifying a live rule set.
    if (action === 'remove') {
      await rm(script, { force: true })
      return {
        agent: 'polytoken',
        state: 'not_installed',
        configPath: configPath ?? script,
        managedHooksPresent: false,
        detail:
          'Shared hook script removed. Remove inactive Orca entries from each Polytoken hooks.json manually.'
      }
    }
    if (!configPath) {
      return hooksJsonErrorStatus(
        'polytoken',
        homedir(),
        'Could not resolve the Polytoken configuration directory'
      )
    }
    const raw = await readOptional(configPath)
    const next = planHooks(raw, action, script, configPath)
    if (!('text' in next)) {
      return next
    }
    const content = polytokenHookScript(dirname(configPath))
    const current = raw !== null && hasCurrentPolytokenHooks(raw, script)
    if (action === 'status') {
      if (next.status.state !== 'installed') {
        return next.status
      }
      const usable =
        current &&
        (await stat(script)
          .then(async (info) => {
            if (!info.isFile()) {
              return false
            }
            await access(script, constants.R_OK | constants.X_OK)
            return (await readOptional(script)) === content
          })
          .catch(() => false))
      return usable
        ? next.status
        : {
            ...next.status,
            state: 'partial',
            hasManagedEntries: false,
            detail: 'Polytoken hooks are inactive or outdated. Retry setup to enable this profile.'
          }
    }
    if (shouldContinue && !shouldContinue()) {
      return cancelled()
    }
    if (raw !== null && !current) {
      const template = getSharedManagedScriptPath('polytoken-hooks.json')
      const managed = updatePolytokenHooks(null, 'install', script).text
      const existing = await readOptional(template)
      if (existing === null) {
        await writeHooksJsonAsync(
          template,
          {},
          { serialized: managed, expectedRaw: null, shouldContinue }
        )
      }
      return shouldContinue && !shouldContinue()
        ? cancelled()
        : manualMerge(configPath, template, existing === null || existing === managed)
    }
    if (raw === null) {
      await writeHooksJsonAsync(
        configPath,
        {},
        { serialized: next.text, expectedRaw: null, shouldContinue }
      )
    }
    if (shouldContinue && !shouldContinue()) {
      return cancelled()
    }
    await restoreManagedScript(script, content, { shouldContinue })
    return shouldContinue && !shouldContinue() ? cancelled() : next.status
  }).catch((error: unknown) => ({
    ...errorStatus('polytoken', error),
    configPath: configPath ?? script
  }))
}

export const polytokenHookService = {
  install: (settings?: AgentLaunchProfileSettings, shouldContinue?: () => boolean) =>
    localHooks('install', settings, shouldContinue),
  remove: (settings?: AgentLaunchProfileSettings) => localHooks('remove', settings),
  getStatus: (settings?: AgentLaunchProfileSettings) => localHooks('status', settings),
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
    if (raw !== null && !hasCurrentPolytokenHooks(raw, script)) {
      const template = posix.join(home, '.orca', 'agent-hooks', 'polytoken-hooks.json')
      const managed = updatePolytokenHooks(null, 'install', script).text
      const ready = await writeTextFileRemoteAtomic(sftp, template, managed, {
        computedFrom: null,
        publish: sftp.publishGuarded
      })
      return manualMerge(configPath, template, ready)
    }
    if (
      raw === null &&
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
    await writeManagedScriptRemote(sftp, script, polytokenHookScript(configDir))
    return next.status
  }
}
