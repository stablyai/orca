import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { readHooksJsonWithRaw } from '../agent-hooks/installation/configuration/hooks-json-read'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import {
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { WINDOWS_ANTIGRAVITY_JSON_POST_SCRIPT } from './windows-hook-json-post'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../agent-hooks/installation/commands/windows-native-hook-executable'
import { publishBundledWindowsNativeHookExecutable } from '../agent-hooks/installation/scripts/windows-native-hook-publish'
import {
  restoreManagedScript,
  refreshManagedScriptIfPresent,
  scriptStillExists
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { ANTIGRAVITY_EVENTS, getAntigravityNoOpStdout, type AntigravityEvent } from './hook-events'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { HOOK_PARENT_CAPTURE } from '../agent-hooks/installation/scripts/hook-process-capture'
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

export { getConfigPath as getAntigravityHookConfigPath }

function getConfigPath(): string {
  return join(homedir(), '.gemini', 'config', 'hooks.json')
}

function getManagedScriptFileName(): string {
  return process.platform === 'win32' ? 'antigravity-hook.cmd' : 'antigravity-hook.sh'
}

function getManagedScriptPath(): string {
  return getSharedManagedScriptPath(getManagedScriptFileName())
}

function getWindowsWrapperScriptPath(event: AntigravityEvent): string {
  return getSharedManagedScriptPath(event.windowsWrapperFileName)
}

function getPosixManagedCommand(scriptPath: string, event: AntigravityEvent): string {
  const command = wrapPosixHookCommand(
    scriptPath,
    { ORCA_ANTIGRAVITY_EVENT: event.eventName },
    { fallbackStdout: getAntigravityNoOpStdout(event.eventName), stdinMayStayOpen: true }
  )
  // ACP hosts tokenize the command into argv; the shell must be the executable, not `if`.
  return `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${command}`)}`
}

function getManagedCommand(scriptPath: string, event: AntigravityEvent): string {
  if (process.platform === 'win32') {
    return wrapWindowsBatchHookCommand(getWindowsWrapperScriptPath(event))
  }
  return getPosixManagedCommand(scriptPath, event)
}

const MAX_INSTALL_CAS_ATTEMPTS = 3

function antigravityErrorStatus(
  configPath: string,
  detail: string,
  failureKind?: AgentHookInstallStatus['failureKind']
): AgentHookInstallStatus {
  return {
    agent: 'antigravity',
    state: 'error',
    configPath,
    managedHooksPresent: false,
    ...(failureKind ? { failureKind } : {}),
    detail
  }
}

export class AntigravityHookService {
  private getWindowsRuntimePath = (): Promise<string> => Promise.resolve(process.execPath)

  setWindowsRuntimePathProvider(provider: () => Promise<string>): void {
    this.getWindowsRuntimePath = provider
  }

  async refreshManagedScripts(): Promise<void> {
    if (process.platform === 'win32' && !(await scriptStillExists(getManagedScriptPath()))) {
      // Nothing to refresh, so skip resolving the runtime path.
      return
    }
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
          getWindowsWrapperScriptPath(event),
          getWindowsWrapperScript(event.eventName)
        )
      }
    }
    await refreshManagedScriptIfPresent(
      getManagedScriptPath(),
      getManagedScript('local', runtimePath)
    )
    const configPath = getConfigPath()
    const raw = await readFile(configPath, 'utf8').catch(() => null)
    if (raw === null) {
      return
    }
    const availableEvents = new Set<AntigravityEvent>()
    for (const event of ANTIGRAVITY_EVENTS) {
      if (
        process.platform !== 'win32' ||
        (await scriptStillExists(getWindowsWrapperScriptPath(event)))
      ) {
        availableEvents.add(event)
      }
    }
    const serialized = refreshAntigravityHookEntries(
      raw,
      (event) =>
        availableEvents.has(event) ? getManagedCommand(getManagedScriptPath(), event) : undefined,
      getAntigravityDefaultTimeoutSeconds()
    )
    if (serialized !== raw) {
      await writeHooksJsonAsync(configPath, {}, { serialized, expectedRaw: raw })
    }
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const { config, raw } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return antigravityErrorStatus(configPath, 'Could not parse Antigravity hooks.json')
    }

    const bundle = getBundle(config)
    const isManagedCommand = createAntigravityManagedCommandMatcher()
    const currentCommands = new Set(
      ANTIGRAVITY_EVENTS.map((event) => getManagedCommand(scriptPath, event))
    )
    const rawIndex = indexRawAntigravityBundleFields(raw)
    const staleManagedPresent = bundleHasStaleManagedCommand(
      bundle,
      isManagedCommand,
      currentCommands,
      raw
    )
    const missing: string[] = []
    let presentCount = 0
    for (const event of ANTIGRAVITY_EVENTS) {
      const definitions = Array.isArray(bundle[event.eventName])
        ? (bundle[event.eventName] as HookDefinition[])
        : []
      const cmd = getManagedCommand(scriptPath, event)
      if (hasManagedCommand(definitions, cmd, rawIndex?.get(event.eventName))) {
        presentCount += 1
      } else {
        missing.push(event.eventName)
      }
    }

    const managedHooksPresent = presentCount > 0 || staleManagedPresent
    let state: AgentHookInstallState
    let detail: string | null
    if (missing.length === 0 && !staleManagedPresent) {
      state = 'installed'
      detail = null
    } else if (presentCount === 0 && !staleManagedPresent) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      detail =
        missing.length > 0
          ? `Managed hook missing for events: ${missing.join(', ')}`
          : 'Stale managed hook entries need cleanup'
    }
    return { agent: 'antigravity', state, configPath, managedHooksPresent, detail }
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
          getWindowsWrapperScriptPath(event),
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
      return this.getStatus()
    }
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const isManagedCommand = createAntigravityManagedCommandMatcher()
    const defaultTimeout = getAntigravityDefaultTimeoutSeconds()
    let scriptsWritten = false

    for (let attempt = 0; attempt < MAX_INSTALL_CAS_ATTEMPTS; attempt++) {
      if (options?.shouldContinue && !options.shouldContinue()) {
        return this.getStatus()
      }
      const snapshot = readHooksJsonWithRaw(configPath)
      if (!snapshot.config) {
        return antigravityErrorStatus(
          configPath,
          'Could not parse Antigravity hooks.json',
          snapshot.failureKind
        )
      }
      if (!scriptsWritten) {
        this.writeLocalManagedScripts(scriptPath, runtimePath)
        scriptsWritten = true
      }
      buildInstalledConfig(
        snapshot.config,
        (event) => getManagedCommand(scriptPath, event),
        isManagedCommand,
        defaultTimeout,
        snapshot.raw
      )
      try {
        await writeHooksJsonAsync(configPath, snapshot.config, {
          expectedRaw: snapshot.raw,
          shouldContinue: options?.shouldContinue
        })
        return this.getStatus()
      } catch (error) {
        if (!(error instanceof ConcurrentFileEditError)) {
          throw error
        }
        if (attempt + 1 >= MAX_INSTALL_CAS_ATTEMPTS) {
          return antigravityErrorStatus(configPath, error.message, 'race')
        }
      }
    }
    return this.getStatus()
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return await installAntigravityHooksRemote(sftp, remoteHome, getPosixManagedCommand)
  }

  async remove(): Promise<AgentHookInstallStatus> {
    const configPath = getConfigPath()
    return await withHooksJsonPathLock(configPath, async () => {
      for (let attempt = 0; attempt < MAX_INSTALL_CAS_ATTEMPTS; attempt++) {
        const snapshot = readHooksJsonWithRaw(configPath)
        if (!snapshot.config) {
          return antigravityErrorStatus(
            configPath,
            'Could not parse Antigravity hooks.json',
            snapshot.failureKind
          )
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
            return antigravityErrorStatus(configPath, error.message, 'race')
          }
          throw error
        }
      }
      return this.getStatus()
    })
  }
}

export const antigravityHookService = new AntigravityHookService()
