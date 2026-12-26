import { access, constants, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errorMessage } from '#shared/errors/error-message'
import { localPolytokenHookPath } from './polytoken-launch-roots'
import { hooksJsonErrorStatus } from '../installation/configuration/hooks-json-read'
import {
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../installation/configuration/hooks-json-write-async'
import {
  type GuardedHookPublisher,
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../installation/remote/hook-text-files-remote'
import { getRemoteFileModeOrDefault } from '../installation/remote/hook-sftp-operations'
import { getSharedManagedScriptPath } from '../installation/scripts/managed-hook-script-path'
import { refreshPolytokenProfile } from '../installation/agent-home-login-shell'
import { skippedStatus, errorStatus } from '../installation/managed-agent-hook-status-report'
import { restoreManagedScript } from '../installation/scripts/managed-hook-script-refresh'
import { writeManagedScriptRemote } from '../installation/scripts/managed-script-write-remote'
import { localPolytokenProfiles, polytokenProfileFiles } from './polytoken-profile-files'
import { polytokenHookScript } from './polytoken-hook-script'
import { hasCurrentPolytokenHooks, SCRIPT_NAME, updatePolytokenHooks } from './polytoken-hooks-json'

type Action = Parameters<typeof updatePolytokenHooks>[1]

function planHooks(raw: string | null, action: Action, script: string, configPath: string) {
  try {
    // Existing arrays are inspection-only, including copies of a different profile.
    const { text, state, managedHooksPresent } = updatePolytokenHooks(
      raw,
      raw !== null && action === 'install' ? 'status' : action,
      script
    )
    const status: AgentHookInstallStatus = {
      agent: 'polytoken',
      configPath,
      state,
      managedHooksPresent,
      detail: null
    }
    return { status, text }
  } catch (error) {
    return hooksJsonErrorStatus('polytoken', configPath, errorMessage(error), true)
  }
}

function cancelled() {
  return skippedStatus('polytoken', 'hooks_disabled', 'Hook installation cancelled.')
}

function latchShouldContinue(shouldContinue?: () => boolean): (() => boolean) | undefined {
  if (!shouldContinue) {
    return undefined
  }
  let stopped = false
  return () => {
    if (stopped || !shouldContinue()) {
      stopped = true
      return false
    }
    return true
  }
}

function manualMerge(configPath: string, template: string, ready: boolean) {
  return hooksJsonErrorStatus(
    'polytoken',
    configPath,
    ready
      ? `Existing hooks left unchanged. Merge the Orca entries from ${template} into ${configPath}, replacing copied Orca entries. Rename any conflicting custom hooks first, then retry.`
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
  await refreshPolytokenProfile()
  const configPath = localPolytokenHookPath(settings)
  const lock = getSharedManagedScriptPath(SCRIPT_NAME)
  return withHooksJsonPathLock<AgentHookInstallStatus>(lock, async () => {
    if (action === 'remove') {
      const paths = await localPolytokenProfiles(true)
      const primary = paths[0] ?? configPath ?? lock
      return {
        agent: 'polytoken',
        state: 'not_installed',
        configPath: primary,
        additionalConfigPaths: paths.slice(1),
        managedHooksPresent: false,
        detail:
          'Profile scripts removed. Remove inactive Orca registrations from the listed hook files manually.'
      }
    }
    if (!configPath) {
      return hooksJsonErrorStatus(
        'polytoken',
        homedir(),
        'Could not resolve the Polytoken configuration directory'
      )
    }
    const files = polytokenProfileFiles(configPath)
    const script = getSharedManagedScriptPath(files.script)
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
    const keepGoing = latchShouldContinue(shouldContinue)
    if (keepGoing && !keepGoing()) {
      return cancelled()
    }
    if (raw !== null && !current) {
      const template = getSharedManagedScriptPath(files.template)
      const managed = updatePolytokenHooks(null, 'install', script).text
      const existing = await readOptional(template)
      if (existing === null) {
        await writeHooksJsonAsync(
          template,
          {},
          { serialized: managed, expectedRaw: null, shouldContinue: keepGoing }
        )
      }
      return keepGoing && !keepGoing()
        ? cancelled()
        : manualMerge(configPath, template, existing === null || existing === managed)
    }
    if (raw === null) {
      await writeHooksJsonAsync(
        configPath,
        {},
        { serialized: next.text, expectedRaw: null, shouldContinue: keepGoing }
      )
    }
    if (keepGoing && !keepGoing()) {
      return cancelled()
    }
    await restoreManagedScript(script, content, { shouldContinue: keepGoing })
    return keepGoing && !keepGoing() ? cancelled() : next.status
  })
    .then(async (status) => {
      if (action !== 'status') {
        return status
      }
      const others = (await localPolytokenProfiles(false)).filter((path) => path !== configPath)
      return others.length
        ? {
            ...status,
            additionalConfigPaths: others,
            managedHooksPresent: true,
            hasManagedEntries: status.hasManagedEntries ?? status.managedHooksPresent
          }
        : status
    })
    .catch((error: unknown) => ({
      ...errorStatus('polytoken', error),
      configPath: configPath ?? lock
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
    configDir: string | undefined,
    shouldContinue: () => boolean = () => true
  ): Promise<AgentHookInstallStatus> {
    const keepGoing = latchShouldContinue(shouldContinue) ?? (() => true)
    if (!keepGoing()) {
      return cancelled()
    }
    if (!configDir || !posix.isAbsolute(configDir) || configDir.includes('\0')) {
      return hooksJsonErrorStatus(
        'polytoken',
        home,
        'Could not resolve the guest Polytoken configuration directory'
      )
    }
    const configPath = posix.join(configDir, 'hooks.json')
    const files = polytokenProfileFiles(configPath)
    const script = posix.join(home, '.orca', 'agent-hooks', files.script)
    const raw = await readTextFileRemote(sftp, configPath)
    if (!keepGoing()) {
      return cancelled()
    }
    const next = planHooks(raw, 'install', script, configPath)
    if (!('text' in next)) {
      return next
    }
    if (raw !== null && !hasCurrentPolytokenHooks(raw, script)) {
      const template = posix.join(home, '.orca', 'agent-hooks', files.template)
      const managed = updatePolytokenHooks(null, 'install', script).text
      const ready = await writeTextFileRemoteAtomic(sftp, template, managed, {
        computedFrom: null,
        publish: sftp.publishGuarded,
        shouldContinue: keepGoing
      })
      return keepGoing() ? manualMerge(configPath, template, ready) : cancelled()
    }
    if (
      raw === null &&
      !(await writeTextFileRemoteAtomic(sftp, configPath, next.text, {
        computedFrom: raw,
        publish: sftp.publishGuarded,
        shouldContinue: keepGoing
      }))
    ) {
      if (!keepGoing()) {
        return cancelled()
      }
      return hooksJsonErrorStatus(
        'polytoken',
        configPath,
        'Polytoken hooks changed during installation'
      )
    }
    if (!keepGoing()) {
      return cancelled()
    }
    const content = polytokenHookScript(
      posix.dirname(configPath),
      sftp.publishGuarded ? files.id : undefined
    )
    const published = await writeManagedScriptRemote(sftp, script, content, keepGoing)
    if (!published || !keepGoing()) {
      return cancelled()
    }
    if (sftp.publishGuarded) {
      const [rules, installed, mode] = await Promise.all([
        readTextFileRemote(sftp, configPath),
        readTextFileRemote(sftp, script),
        getRemoteFileModeOrDefault(sftp, script, 0)
      ])
      if (!keepGoing()) {
        return cancelled()
      }
      if (
        !rules ||
        !hasCurrentPolytokenHooks(rules, script) ||
        installed !== content ||
        mode !== 0o755
      ) {
        return hooksJsonErrorStatus(
          'polytoken',
          configPath,
          'Could not verify the guest Polytoken installation'
        )
      }
    }
    return next.status
  }
}
