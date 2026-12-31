import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '#shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { CUSTOM_CLI_AGENT_ID_ENV } from '#shared/agent-launch/custom-cli-agents'
import { getCustomCliAgentConfig } from '#shared/agent-status/process/custom-cli-process-registry'
import { expandHomePrefix } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { getClaudeHookPluginDir } from '../../claude/hooks/claude-hook-plugin'
import { piTitlebarExtensionService } from '../../pi/managed-extensions/titlebar-extension-service'
import { exposePiManagedExtensionEnv } from './pi-agent'
import type { BuildPtyHostEnvOptions } from './types'

function expandLeadingTilde(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  const trimmed = value.trim()
  if (trimmed === '~') {
    return homedir()
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return trimmed
}

/** Only an explicit folder from the registered profile outranks Orca's selected Codex account. */
export function customCliNamesCodexHome(env?: Readonly<Record<string, string>>): boolean {
  const id = env?.[CUSTOM_CLI_AGENT_ID_ENV]
  const home = env?.CODEX_HOME
  return Boolean(
    id &&
    home &&
    getCustomCliAgentConfig(id)?.env?.CODEX_HOME === home &&
    isAbsolute(expandHomePrefix(home))
  )
}

/** A custom CLI's environment is typed as in a shell (Orca's own presets say `~/.claude-work`), but no
 *  shell reads it, so its `~/` becomes the home folder of the computer that runs the CLI. */
export function expandCustomCliHomeEnv(baseEnv: Record<string, string>, isWsl?: boolean): void {
  const typed = getCustomCliAgentConfig(baseEnv[CUSTOM_CLI_AGENT_ID_ENV] ?? '')?.env
  // A WSL terminal has another home folder than this process.
  for (const name of isWsl ? [] : Object.keys(typed ?? {})) {
    if (baseEnv[name]) {
      baseEnv[name] = expandHomePrefix(baseEnv[name])
    }
  }
}

/** Wires Orca hook presets (`claude-hooks`, `pi-extension`) into PTY env for custom CLI agents. */
export function applyCustomCliHookPresetEnv(
  ptyId: string,
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions,
  preexistingPiAgentDir: string | undefined
): void {
  delete baseEnv.ORCA_CUSTOM_HOOK_PATH
  // A resumed custom agent launches as Claude, so the id its settings go by comes first.
  const agentId = baseEnv[CUSTOM_CLI_AGENT_ID_ENV] ?? opts.launchAgent
  if (!opts.agentStatusHooksEnabled || typeof agentId !== 'string') {
    return
  }
  const customCli = getCustomCliAgentConfig(agentId)
  if (!customCli?.hookPreset || customCli.hookPreset === 'none') {
    return
  }
  if (customCli.hookPreset === 'http-status') {
    baseEnv.ORCA_CUSTOM_HOOK_PATH = `/hook/custom/status/${customCli.id}`
    return
  }
  if (customCli.hookPreset === 'claude-hooks') {
    baseEnv.ORCA_CUSTOM_HOOK_PATH = `/hook/custom/claude/${customCli.id}`
    if (opts.isWsl !== true) {
      const pluginDir = getClaudeHookPluginDir(opts.userDataPath)
      baseEnv[CLAUDE_HOOK_PLUGIN_DIR_ENV] = pluginDir
      const existingDirs = (baseEnv.CLAUDE_CODE_PLUGIN_DIRS ?? '').split(delimiter).filter(Boolean)
      if (!existingDirs.includes(pluginDir)) {
        baseEnv.CLAUDE_CODE_PLUGIN_DIRS = [...existingDirs, pluginDir].join(delimiter)
      }
    }
    return
  }
  if (customCli.hookPreset === 'pi-extension') {
    baseEnv.ORCA_CUSTOM_HOOK_PATH = `/hook/custom/pi/${customCli.id}`
    if (opts.isWsl !== true) {
      const targetPiDir =
        expandLeadingTilde(customCli.env?.PI_CODING_AGENT_DIR ?? baseEnv.PI_CODING_AGENT_DIR) ??
        preexistingPiAgentDir
      const piEnv = piTitlebarExtensionService.buildPtyEnv(ptyId, targetPiDir, 'pi', {
        materializeDefaultHome: true,
        cliOnPath: true
      })
      Object.assign(baseEnv, piEnv)
      exposePiManagedExtensionEnv(baseEnv, 'pi', piEnv)
    }
  }
}
