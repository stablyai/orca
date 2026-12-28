import { access, readFile, rmdir, rm } from 'node:fs/promises'
import { withHooksJsonPathLock } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { errorStatus } from '../agent-hooks/installation/managed-agent-hook-status-report'
import { dirname, join, resolve } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'

import {
  type HermesConfig,
  disablePlugin,
  updateConfigContent,
  getConfigEnablement,
  installOrcaStatusContent,
  refreshProfileOrcaStatusContent,
  removeOrcaStatusContent
} from './hermes-config-yaml'
import { HERMES_CHAT_PLUGIN_NAME, HERMES_PLUGIN_NAME } from './hermes-managed-plugin-source'
import { getHermesHomeAsync, resolveHermesActiveProfileHome } from './hermes-default-home'
import { hermesSettingsHome, hermesSettingsProfileHome } from './hermes-arguments-profile'
import { ensureHermesGatewayPluginCurrent } from './hermes-gateway-plugin-currency'
import {
  getConfigPath,
  getPluginDir,
  getPluginFilesState,
  listHermesProfileHomes,
  readConfigFile,
  writePluginConfig
} from './hermes-home-filesystem'
import { installHermesHooksRemote } from './hermes-remote-hook-install'
import type { ManagedAgentHookInstallOptions } from '../agent-hooks/installation/managed-agent-hook-registry'
import type { AgentLaunchProfileSettings } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { hermesProfileRoot } from '../../shared/agent-launch/startup/hermes-profile'

function buildStatus(
  configPath: string,
  config: HermesConfig,
  pluginFiles: Awaited<ReturnType<typeof getPluginFilesState>>
): AgentHookInstallStatus {
  const enablement = getConfigEnablement(config)
  const details = [
    pluginFiles.detail,
    enablement.detail,
    !enablement.enabled ? 'orca-status is not enabled in Hermes config.yaml' : null,
    enablement.disabled ? 'orca-status is disabled in Hermes config.yaml' : null
  ].filter((detail): detail is string => Boolean(detail))

  let state: AgentHookInstallState
  if (!pluginFiles.present && !enablement.enabled) {
    state = 'not_installed'
  } else if (
    pluginFiles.present &&
    pluginFiles.managed &&
    enablement.enabled &&
    !enablement.disabled
  ) {
    state = 'installed'
  } else {
    state = 'partial'
  }

  return {
    agent: 'hermes',
    state,
    configPath,
    managedHooksPresent: pluginFiles.present && pluginFiles.managed,
    detail: state === 'installed' || state === 'not_installed' ? null : details.join('; ')
  }
}

type HermesHomes = { processHome: string; launchHome: string; roots: string[] }

/** This process's Hermes home, and the roots whose homes Orca's copies serve: its own, and the one
 *  the settings' launch env pins (a HERMES_HOME inside `profiles/` belongs to its root). */
function hermesHomesForSettings(
  settings: AgentLaunchProfileSettings,
  processHome: string
): HermesHomes {
  const launchHome = hermesSettingsHome(settings, processHome)
  return {
    processHome,
    launchHome,
    roots: [...new Set([processHome, launchHome].map(hermesProfileRoot))]
  }
}

async function launchHomes(homes: HermesHomes, settings: AgentLaunchProfileSettings) {
  const launched = await Promise.all([
    ...[...new Set([homes.processHome, homes.launchHome])].map(resolveHermesActiveProfileHome),
    hermesSettingsProfileHome(hermesProfileRoot(homes.launchHome), settings)
  ])
  return new Set(launched.flatMap((home) => (home ? [home] : [])))
}

// A profile change can redirect a launch without touching the root config or Orca settings.
export async function hermesLaunchHookFiles(
  settings: AgentLaunchProfileSettings
): Promise<string[]> {
  const homes = hermesHomesForSettings(settings, await getHermesHomeAsync())
  const selected = await launchHomes(homes, settings)
  selected.add(homes.processHome)
  return [...selected].flatMap((home) => {
    const dir = getPluginDir(home)
    return [getConfigPath(home), join(dir, 'plugin.yaml'), join(dir, '__init__.py')]
  })
}

async function removePluginFiles(dir: string): Promise<void> {
  const files = await getPluginFilesState(dir)
  if (files.error || files.unmanaged) {
    return
  }
  for (const [file, before] of files.contents) {
    if ((await readFile(file, 'utf8')) === before) {
      await rm(file, { force: true })
    }
  }
  try {
    await rmdir(dir)
  } catch {
    // Leave any user files and Python caches in place.
  }
}

// A terminal plugin also provides Chat identity. Switch providers in one config edit.
async function commitPluginChange(
  configPath: string,
  before: string | null,
  next: string,
  install?: Pick<ManagedAgentHookInstallOptions, 'shouldContinue'>
): Promise<boolean> {
  const dir = getPluginDir(dirname(configPath), HERMES_CHAT_PLUGIN_NAME)
  const session = await getPluginFilesState(dir)
  const ownedChat = session.managed || (!session.present && session.contents.size > 0)
  if (ownedChat || (!session.present && next.includes(HERMES_CHAT_PLUGIN_NAME))) {
    const edit = updateConfigContent(next, (config) =>
      disablePlugin(config, HERMES_CHAT_PLUGIN_NAME)
    )
    if (edit.content === null) {
      throw new Error(edit.detail ?? 'Could not replace the Hermes Chat plugin')
    }
    next = edit.content
  }
  const saved = await writePluginConfig(
    configPath,
    before,
    next,
    install && { plugin: HERMES_PLUGIN_NAME, shouldContinue: install.shouldContinue }
  )
  if (saved && ownedChat) {
    await removePluginFiles(dir)
  }
  return saved
}

async function installLaunchedProfiles(
  homes: HermesHomes,
  launched: ReadonlySet<string>,
  shouldContinue?: () => boolean
): Promise<void> {
  for (const home of launched) {
    if (resolve(home) === resolve(homes.processHome)) {
      continue
    }
    try {
      const configPath = getConfigPath(home)
      await withHooksJsonPathLock(configPath, async () => {
        // Never create a missing HERMES_HOME just because the launch env pins it.
        if (
          !(await access(home).then(
            () => true,
            () => false
          ))
        ) {
          return
        }
        const parsed = await readConfigFile(configPath)
        if (!parsed.ok) {
          return
        }
        const next = refreshProfileOrcaStatusContent(parsed.content, true)
        if (next.content === null || shouldContinue?.() === false) {
          return
        }
        if (
          await commitPluginChange(configPath, parsed.content, next.content, { shouldContinue })
        ) {
          reloadStaleGateway(home)
        }
      })
    } catch (error) {
      console.warn(`[hermes] skipped profile ${home}:`, error)
    }
  }
}

async function removeProfilePlugins(home: string): Promise<void> {
  const status = await getPluginFilesState(getPluginDir(home))
  const chat = await getPluginFilesState(getPluginDir(home, HERMES_CHAT_PLUGIN_NAME))
  const configPath = getConfigPath(home)
  const parsed = await readConfigFile(configPath)
  if (!parsed.ok) {
    if (!status.managed && !chat.managed) {
      return
    }
    throw new Error(`Could not parse Hermes config.yaml: ${parsed.detail}`)
  }
  // A missing plugin can still have a stale registration. Never disable a user-owned copy.
  const removeStatus =
    status.managed ||
    (!status.present && (status.contents.size > 0 || getConfigEnablement(parsed.config).enabled))
  const removeChat =
    chat.managed ||
    (!chat.present &&
      (chat.contents.size > 0 ||
        getConfigEnablement(parsed.config, HERMES_CHAT_PLUGIN_NAME).enabled))
  if (!removeStatus && !removeChat) {
    return
  }
  // Chat alone never adds terminal passthrough names.
  const next: ReturnType<typeof removeOrcaStatusContent> = removeStatus
    ? removeOrcaStatusContent(parsed.content)
    : { content: parsed.content ?? '' }
  if (next.content === null) {
    throw new Error(`Could not update Hermes config.yaml: ${next.detail ?? 'unknown error'}`)
  }
  await commitPluginChange(configPath, parsed.content, next.content)
  if (removeStatus && status.contents.size > 0) {
    await removePluginFiles(getPluginDir(home))
  }
}

/** A gateway already running keeps the plugin it loaded, so the one just written reaches its tools only after a reload. */
function reloadStaleGateway(home: string): void {
  void ensureHermesGatewayPluginCurrent(home).then(
    (state) => {
      if (state === 'stale') {
        console.warn(`[hermes] the gateway for ${home} still runs an older Orca plugin`)
      }
    },
    (error: unknown) => console.warn(`[hermes] could not check the gateway for ${home}:`, error)
  )
}

export class HermesHookService {
  async getStatus(): Promise<AgentHookInstallStatus> {
    const home = await getHermesHomeAsync()
    const configPath = getConfigPath(home)
    const parsed = await readConfigFile(configPath)
    const pluginFiles = await getPluginFilesState(getPluginDir(home))
    if (!parsed.ok) {
      return {
        agent: 'hermes',
        state: 'error',
        configPath,
        managedHooksPresent: pluginFiles.managed,
        failureKind: parsed.failureKind,
        detail: `Could not parse Hermes config.yaml: ${parsed.detail}`
      }
    }
    return buildStatus(configPath, parsed.config, pluginFiles)
  }

  async install(options?: ManagedAgentHookInstallOptions): Promise<AgentHookInstallStatus> {
    const settings = options?.launchSettings ?? {}
    const homes = hermesHomesForSettings(settings, await getHermesHomeAsync())
    const launchedHomes = await launchHomes(homes, settings)
    const configPath = getConfigPath(homes.processHome)
    const failure = await withHooksJsonPathLock(
      configPath,
      async (): Promise<AgentHookInstallStatus | undefined> => {
        const dir = getPluginDir(homes.processHome)
        const pluginFiles = await getPluginFilesState(dir)
        const parsed = await readConfigFile(configPath)
        if (!parsed.ok || pluginFiles.unmanaged || options?.shouldContinue?.() === false) {
          return this.getStatus()
        }
        if (pluginFiles.error) {
          return {
            agent: 'hermes',
            state: 'error',
            configPath,
            managedHooksPresent: false,
            detail: pluginFiles.detail
          }
        }
        const next = installOrcaStatusContent(parsed.content)
        if (next.content === null) {
          return {
            agent: 'hermes',
            state: 'error',
            configPath,
            managedHooksPresent: pluginFiles.managed,
            detail: `Could not update Hermes config.yaml: ${next.detail ?? 'unknown error'}`
          }
        }
        if (!(await commitPluginChange(configPath, parsed.content, next.content, options ?? {}))) {
          return this.getStatus()
        }
        reloadStaleGateway(homes.processHome)
        return undefined
      }
    )
    if (failure) {
      return failure
    }
    await installLaunchedProfiles(homes, launchedHomes, options?.shouldContinue)
    return this.getStatus()
  }

  installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return installHermesHooksRemote(sftp, remoteHome)
  }

  async remove(
    options?: Pick<ManagedAgentHookInstallOptions, 'launchSettings'>
  ): Promise<AgentHookInstallStatus> {
    const homes = hermesHomesForSettings(options?.launchSettings ?? {}, await getHermesHomeAsync())
    let failure: AgentHookInstallStatus | undefined
    for (const home of await listHermesProfileHomes(homes.roots)) {
      try {
        await withHooksJsonPathLock(getConfigPath(home), () => removeProfilePlugins(home))
      } catch (error) {
        failure ??= {
          ...errorStatus('hermes', error),
          configPath: getConfigPath(home),
          managedHooksPresent: true
        }
      }
    }
    return failure ?? this.getStatus()
  }
}

export const hermesHookService = new HermesHookService()
