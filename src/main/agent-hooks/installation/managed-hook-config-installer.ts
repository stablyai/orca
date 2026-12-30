import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '#shared/errors/error-message'
import { wrapPosixHookCommand } from './commands/posix-hook-command'
import { wrapWindowsBatchHookCommand } from './commands/windows-direct-cmd-hook-command'
import { HooksNotAnObjectError } from './configuration/jsonc-hooks-object'
import { writeHooksJson } from './configuration/hooks-json-write'
import { editTextFileRemote } from './remote/hook-text-files-remote'
import { getSharedManagedScriptPath } from './scripts/managed-hook-script-path'
import { refreshManagedScriptIfPresent } from './scripts/managed-hook-script-refresh'
import { writeManagedScript } from './scripts/managed-hook-script-write'
import { writeManagedScriptRemote } from './scripts/managed-script-write-remote'
import type { HookScriptTarget } from './scripts/status-hook-script'

type ConfigStatus = Omit<AgentHookInstallStatus, 'agent' | 'configPath'>
type ReadConfig<Config> = { config: Config } | { problem: ConfigStatus }
type HookScript = { fileName: string; command: string }
type HooksEdit = {
  /** Null leaves the file alone. */
  text: string | null
  /** Why the hooks could not go in; `text` is then only a repair, without hooks. */
  refusal?: string
}

/** An agent whose status hooks are entries in one settings file, described by functions over that file's text. */
export type ManagedHookConfig<Config> = {
  agent: AgentHookTarget
  displayName: string
  scriptBaseName: string
  script: (target: HookScriptTarget) => string
  configPath: () => string
  remoteConfigPath: (remoteHome: string) => string
  /** A status instead of a config means the file must be left alone. */
  read: (configPath: string) => ReadConfig<Config>
  parseRemote: (text: string | null, configPath: string) => ReadConfig<Config>
  withHooks: (config: Config, script: HookScript) => HooksEdit
  /** Null when there is nothing of Orca's to take out. */
  withoutHooks: (config: Config, scriptFileName: string) => string | null
  status: (config: Config, command: string) => ConfigStatus
  /** Mode for a settings file Orca creates; an existing file keeps its own. */
  newFileMode?: number
}

export type ManagedHookConfigService = {
  getStatus: () => AgentHookInstallStatus
  install: () => AgentHookInstallStatus
  installRemote: (sftp: SFTPWrapper, remoteHome: string) => Promise<AgentHookInstallStatus>
  remove: () => AgentHookInstallStatus
  refreshManagedScripts: () => Promise<void>
}

/** The kind is for a local file only: it tells the user which file to repair. */
export function unusableConfig(
  detail: string,
  failureKind?: 'parse' | 'read'
): { problem: ConfigStatus } {
  return { problem: { ...failed(detail), ...(failureKind ? { failureKind } : {}) } }
}

const failed = (detail: string): ConfigStatus => ({
  state: 'error',
  managedHooksPresent: false,
  detail
})

export function createManagedHookConfigService<Config>(
  agent: ManagedHookConfig<Config>
): ManagedHookConfigService {
  const localScript = (): HookScript & { path: string } => {
    const windows = process.platform === 'win32'
    const fileName = `${agent.scriptBaseName}.${windows ? 'cmd' : 'sh'}`
    const path = getSharedManagedScriptPath(fileName)
    const command = windows ? wrapWindowsBatchHookCommand(path) : wrapPosixHookCommand(path)
    return { fileName, path, command }
  }
  const at = (configPath: string, { state, ...status }: ConfigStatus): AgentHookInstallStatus => ({
    agent: agent.agent,
    state,
    configPath,
    ...status
  })
  const write = (configPath: string, text: string): void => {
    writeHooksJson(configPath, {}, { serialized: text, defaultMode: agent.newFileMode })
  }

  const getStatus = (): AgentHookInstallStatus => {
    const configPath = agent.configPath()
    const read = agent.read(configPath)
    return at(
      configPath,
      'problem' in read ? read.problem : agent.status(read.config, localScript().command)
    )
  }

  return {
    getStatus,

    install() {
      const configPath = agent.configPath()
      const read = agent.read(configPath)
      if ('problem' in read) {
        return at(configPath, read.problem)
      }
      const script = localScript()
      let edit: HooksEdit
      try {
        edit = agent.withHooks(read.config, script)
      } catch (error) {
        if (error instanceof HooksNotAnObjectError) {
          console.warn(
            `[agent-hooks] ${agent.displayName} hooks not added to ${configPath}: ${error.message}`
          )
          return at(configPath, unusableConfig(error.message, 'parse').problem)
        }
        throw error
      }
      const { text, refusal } = edit
      // The script goes first so the settings never point at a missing file.
      if (refusal === undefined) {
        writeManagedScript(script.path, agent.script('local'))
      }
      if (text !== null) {
        write(configPath, text)
      }
      if (refusal !== undefined) {
        console.warn(
          `[agent-hooks] ${agent.displayName} managed hook install failed for ${configPath}: ${refusal}`
        )
        return at(configPath, failed(refusal))
      }
      return getStatus()
    },

    // Remote hosts run hooks through sh, whatever this machine runs.
    async installRemote(sftp, remoteHome) {
      const configPath = agent.remoteConfigPath(remoteHome)
      const fileName = `${agent.scriptBaseName}.sh`
      const scriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/${fileName}`
      try {
        const command = wrapPosixHookCommand(scriptPath)
        const status = await editTextFileRemote<ConfigStatus>(sftp, configPath, async (current) => {
          const read = agent.parseRemote(current, configPath)
          if ('problem' in read) {
            return { text: null, result: read.problem }
          }
          const { text, refusal } = agent.withHooks(read.config, { fileName, command })
          if (refusal !== undefined) {
            return { text, result: failed(refusal) }
          }
          await writeManagedScriptRemote(sftp, scriptPath, agent.script('posix'))
          return { text, result: { state: 'installed', managedHooksPresent: true, detail: null } }
        })
        return at(configPath, status)
      } catch (error) {
        return at(configPath, failed(errorMessage(error)))
      }
    },

    remove() {
      const configPath = agent.configPath()
      const read = agent.read(configPath)
      if ('problem' in read) {
        return at(configPath, read.problem)
      }
      const text = agent.withoutHooks(read.config, localScript().fileName)
      if (text !== null) {
        write(configPath, text)
      }
      return getStatus()
    },

    refreshManagedScripts: async () => {
      await refreshManagedScriptIfPresent(localScript().path, agent.script('local'))
    }
  }
}
