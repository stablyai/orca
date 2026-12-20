import type { Node } from 'jsonc-parser'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { reconcileProfileHooks } from './profiles/agy-profile-hooks'
import { readFile } from 'node:fs/promises'
import type { SFTPWrapper } from 'ssh2'
import { hookStatus } from './hooks-json-status'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { readHooksJsonWithRaw } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { shouldRepairOrphanedWindowsHookCommand } from '../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import { WINDOWS_ANTIGRAVITY_JSON_POST_SCRIPT } from './windows-hook-json-post'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../agent-hooks/installation/commands/windows-native-hook-executable'
import { publishBundledWindowsNativeHookExecutable } from '../agent-hooks/installation/scripts/windows-native-hook-publish'
import {
  restoreManagedScript,
  refreshManagedScriptIfPresent,
  scriptStillExists
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { ANTIGRAVITY_EVENTS, type AntigravityEvent } from './hook-events'
import {
  getAntigravityHookConfigPath,
  getAntigravityManagedCommand,
  getAntigravityManagedScriptPath,
  getAntigravityPosixManagedCommand,
  getAntigravityWindowsWrapperScriptPath
} from './hook-command'
import { getManagedScript, getWindowsWrapperScript } from './hook-script'
import {
  buildInstalledConfig,
  bundleHasStaleManagedCommand,
  createAntigravityManagedCommandMatcher,
  getAntigravityDefaultTimeoutSeconds,
  getBundle,
  hasManagedCommand,
  indexRawAntigravityBundleFields,
  removeInstalledConfig
} from './hooks-json-bundle'
import { refreshAntigravityHookEntries } from './hook-entry-refresh'
import { installAntigravityHooksRemote } from './remote-hook-install'
import {
  getAntigravityTuiStateScript,
  getAntigravityTuiStateScriptPath,
  installLocalAntigravityTuiStateSettings,
  removeLocalAntigravityTuiStateSettings
} from './tui-state-settings'

const MAX_INSTALL_CAS_ATTEMPTS = 3

function antigravityErrorStatus(configPath: string, detail: string): AgentHookInstallStatus {
  return {
    agent: 'antigravity',
    state: 'error',
    configPath,
    managedHooksPresent: false,
    detail
  }
}

export class AntigravityHookService {
  private getWindowsRuntimePath = (): Promise<string> => Promise.resolve(process.execPath)

  setWindowsRuntimePathProvider(provider: () => Promise<string>): void {
    this.getWindowsRuntimePath = provider
  }

  async refreshManagedScripts(): Promise<void> {
    const corePresent =
      process.platform !== 'win32' ||
      (await scriptStillExists(getAntigravityManagedScriptPath())) ||
      (await scriptStillExists(getAntigravityTuiStateScriptPath()))
    if (corePresent) {
      const runtimePath =
        process.platform === 'win32' ? await this.getWindowsRuntimePath() : undefined
      if (process.platform === 'win32') {
        await restoreManagedScript(
          getSharedManagedScriptPath('antigravity-hook-post.cjs'),
          WINDOWS_ANTIGRAVITY_JSON_POST_SCRIPT
        )
        // Installs from before #41298 lack the native reader the refreshed core prefers.
        await publishBundledWindowsNativeHookExecutable(
          getSharedManagedScriptPath(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME),
          { createMissing: true }
        )
        for (const event of ANTIGRAVITY_EVENTS) {
          await refreshManagedScriptIfPresent(
            getAntigravityWindowsWrapperScriptPath(event),
            getWindowsWrapperScript(event.eventName)
          )
        }
      }
      await refreshManagedScriptIfPresent(
        getAntigravityManagedScriptPath(),
        getManagedScript('local', runtimePath)
      )
      await refreshManagedScriptIfPresent(
        getAntigravityTuiStateScriptPath(),
        getAntigravityTuiStateScript('local', runtimePath)
      )
    }
    if (agyProfileRoutingEnabled()) {
      await reconcileProfileHooks('refresh')
      return
    }
    const configPath = getAntigravityHookConfigPath()
    const raw = await readFile(configPath, 'utf8').catch(() => null)
    if (raw === null) {
      return
    }
    const availableEvents = new Set<AntigravityEvent>()
    if (corePresent) {
      for (const event of ANTIGRAVITY_EVENTS) {
        if (
          process.platform !== 'win32' ||
          (await scriptStillExists(getAntigravityWindowsWrapperScriptPath(event)))
        ) {
          availableEvents.add(event)
        }
      }
    }
    const serialized = refreshAntigravityHookEntries(
      raw,
      (event, existingCommand) => {
        if (availableEvents.has(event)) {
          return getAntigravityManagedCommand(getAntigravityManagedScriptPath(), event)
        }
        // Upgrade orphaned unguarded or ReadToEnd-hanging Orca Windows entries in place even after
        // ~/.orca/agent-hooks removal, without touching user-owned paths.
        if (
          process.platform === 'win32' &&
          shouldRepairOrphanedWindowsHookCommand(existingCommand)
        ) {
          return getAntigravityManagedCommand(getAntigravityManagedScriptPath(), event)
        }
        return undefined
      },
      getAntigravityDefaultTimeoutSeconds()
    )
    if (serialized !== raw) {
      await writeHooksJsonAsync(configPath, {}, { serialized, expectedRaw: raw })
    }
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getAntigravityHookConfigPath()
    return AntigravityHookService.configStatus(configPath, readHooksJsonWithRaw(configPath))
  }
  static configStatus(
    configPath: string,
    { config, raw }: ReturnType<typeof readHooksJsonWithRaw>,
    tree?: Node
  ): AgentHookInstallStatus {
    const scriptPath = getAntigravityManagedScriptPath()
    if (!config) {
      return antigravityErrorStatus(configPath, 'Could not parse Antigravity hooks.json')
    }

    const bundle = getBundle(config)
    const isManagedCommand = createAntigravityManagedCommandMatcher()
    const currentCommands = new Set(
      ANTIGRAVITY_EVENTS.map((event) => getAntigravityManagedCommand(scriptPath, event))
    )
    const rawIndex = indexRawAntigravityBundleFields(raw, tree)
    const stale = bundleHasStaleManagedCommand(bundle, isManagedCommand, currentCommands, rawIndex)
    const missing: string[] = []
    let presentCount = 0
    for (const event of ANTIGRAVITY_EVENTS) {
      const definitions = Array.isArray(bundle[event.eventName])
        ? (bundle[event.eventName] as HookDefinition[])
        : []
      const cmd = getAntigravityManagedCommand(scriptPath, event)
      if (hasManagedCommand(definitions, cmd, rawIndex?.get(event.eventName))) {
        presentCount += 1
      } else {
        missing.push(event.eventName)
      }
    }

    return hookStatus(configPath, missing, presentCount, stale)
  }

  private writeLocalManagedScripts(scriptPath: string, runtimePath: string | undefined): void {
    if (process.platform === 'win32') {
      writeManagedScript(
        getSharedManagedScriptPath('antigravity-hook-post.cjs'),
        WINDOWS_ANTIGRAVITY_JSON_POST_SCRIPT
      )
      // Off the main thread's sync path; until it lands the core uses the Node reader.
      void publishBundledWindowsNativeHookExecutable(
        getSharedManagedScriptPath(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME),
        { createMissing: true }
      )
    }
    writeManagedScript(scriptPath, getManagedScript('local', runtimePath))
    if (process.platform === 'win32') {
      // Event wrappers avoid nested quoting in cmd.exe hook commands.
      for (const event of ANTIGRAVITY_EVENTS) {
        writeManagedScript(
          getAntigravityWindowsWrapperScriptPath(event),
          getWindowsWrapperScript(event.eventName)
        )
      }
    }
  }

  async install(options?: { shouldContinue?: () => boolean }): Promise<AgentHookInstallStatus> {
    const runtimePath =
      process.platform === 'win32' ? await this.getWindowsRuntimePath() : undefined
    // A disable that removed the hooks during the await must not be undone by this write.
    if (options?.shouldContinue && !options.shouldContinue()) {
      return agyProfileRoutingEnabled() ? reconcileProfileHooks('status') : this.getStatus()
    }
    if (agyProfileRoutingEnabled()) {
      this.writeLocalManagedScripts(getAntigravityManagedScriptPath(), runtimePath)
      return reconcileProfileHooks('install', options?.shouldContinue)
    }
    const configPath = getAntigravityHookConfigPath()
    const scriptPath = getAntigravityManagedScriptPath()
    const isManagedCommand = createAntigravityManagedCommandMatcher()
    const defaultTimeout = getAntigravityDefaultTimeoutSeconds()
    let scriptsWritten = false

    for (let attempt = 0; attempt < MAX_INSTALL_CAS_ATTEMPTS; attempt++) {
      if (options?.shouldContinue && !options.shouldContinue()) {
        return this.getStatus()
      }
      const snapshot = readHooksJsonWithRaw(configPath)
      if (!snapshot.config) {
        return antigravityErrorStatus(configPath, 'Could not parse Antigravity hooks.json')
      }
      if (!scriptsWritten) {
        this.writeLocalManagedScripts(scriptPath, runtimePath)
        scriptsWritten = true
      }
      buildInstalledConfig(
        snapshot.config,
        (event) => getAntigravityManagedCommand(scriptPath, event),
        isManagedCommand,
        defaultTimeout,
        snapshot.raw
      )
      try {
        await writeHooksJsonAsync(configPath, snapshot.config, {
          expectedRaw: snapshot.raw,
          shouldContinue: options?.shouldContinue
        })
        await installLocalAntigravityTuiStateSettings({
          runtimePath,
          shouldContinue: options?.shouldContinue
        })
        return this.getStatus()
      } catch (error) {
        if (!(error instanceof ConcurrentFileEditError)) {
          throw error
        }
        if (attempt + 1 >= MAX_INSTALL_CAS_ATTEMPTS) {
          return antigravityErrorStatus(configPath, error.message)
        }
      }
    }
    return this.getStatus()
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    if (agyProfileRoutingEnabled()) {
      return antigravityErrorStatus(
        '',
        'Managed profile hooks are unavailable on this remote host.'
      )
    }
    return await installAntigravityHooksRemote(sftp, remoteHome, getAntigravityPosixManagedCommand)
  }

  async remove(): Promise<AgentHookInstallStatus> {
    if (agyProfileRoutingEnabled()) {
      return reconcileProfileHooks('remove')
    }
    const configPath = getAntigravityHookConfigPath()
    const status = await withHooksJsonPathLock(configPath, async () => {
      for (let attempt = 0; attempt < MAX_INSTALL_CAS_ATTEMPTS; attempt++) {
        const snapshot = readHooksJsonWithRaw(configPath)
        if (!snapshot.config) {
          return antigravityErrorStatus(configPath, 'Could not parse Antigravity hooks.json')
        }
        if (snapshot.raw === null || !removeInstalledConfig(snapshot.config, snapshot.raw)) {
          return this.getStatus()
        }
        try {
          await writeHooksJsonAsync(configPath, snapshot.config, { expectedRaw: snapshot.raw })
          return this.getStatus()
        } catch (error) {
          if (error instanceof ConcurrentFileEditError) {
            if (attempt + 1 < MAX_INSTALL_CAS_ATTEMPTS) {
              continue
            }
            return antigravityErrorStatus(configPath, error.message)
          }
          throw error
        }
      }
      return this.getStatus()
    })
    await removeLocalAntigravityTuiStateSettings()
    return status
  }
}

export const antigravityHookService = new AntigravityHookService()
export const readAntigravityHookStatus = () =>
  agyProfileRoutingEnabled() ? reconcileProfileHooks('status') : antigravityHookService.getStatus()
