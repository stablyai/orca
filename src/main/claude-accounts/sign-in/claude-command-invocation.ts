import { buildWindowsCmdShimCommandLine } from '@orca/process-host/windows-command-line'
import { withCliRuntimeOnPath } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { WindowsHostInteractiveLoginSpawn } from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../shared/shell/wsl/wsl-login-shell-command'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { resolveWslExecutablePath } from '../../wsl/execution/wsl-executable-path'
import { stripInheritedAgentSessionEnv } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  buildConfiguredProxyEnv,
  type NetworkProxySettings
} from '../../../shared/network/network-proxy'
import type { ClaudeCommandConfig } from './claude-command-process'

type ClaudeSpawnConfig = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments: boolean
}

// Match account terminals; the token exchange after the browser callback needs the configured proxy.
function claudeLoginEnv(
  configDir: string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): NodeJS.ProcessEnv {
  return {
    ...buildConfiguredProxyEnv(networkProxySettings),
    CLAUDE_CONFIG_DIR: configDir,
    ...(browser ? { BROWSER: browser } : {})
  }
}

function wslClaudeCommand(linuxPath: string, args: string[], browser: string | undefined): string {
  const claude = `claude ${args.map(quotePosixShell).join(' ')}`
  const configDir = `CLAUDE_CONFIG_DIR=${quotePosixShell(linuxPath)}`
  if (!browser) {
    return `exec env ${configDir} ${claude}`
  }
  // WSL share writes lack execute permission; attempt chmod without blocking login on failure.
  const helper = quotePosixShell(browser)
  return `chmod 700 ${helper}; exec env ${configDir} BROWSER=${helper} ${claude}`
}

export function resolveClaudeInvocation(
  args: string[],
  configDir: ClaudeCommandConfig,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null,
  hostClaudeCommand: () => string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): ClaudeSpawnConfig {
  const inheritedEnv = { ...process.env }
  stripInheritedAgentSessionEnv(inheritedEnv)
  const loginEnv = (overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    overlayEnvironmentVariables(inheritedEnv, overrides, process.platform)
  return interactiveLogin
    ? {
        command: interactiveLogin.command,
        args: interactiveLogin.args,
        env: withCliRuntimeOnPath(
          hostClaudeCommand(),
          loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
        ),
        windowsVerbatimArguments: false
      }
    : configDir.linuxPath && configDir.wslDistro
      ? {
          // The distro's login shell finds Claude installed through nvm or mise.
          command: resolveWslExecutablePath(),
          args: buildWslExecArgs(configDir.wslDistro, [
            '/bin/sh',
            '-c',
            buildWslLoginShellCommand(wslClaudeCommand(configDir.linuxPath, args, browser))
          ]),
          env: inheritedEnv,
          windowsVerbatimArguments: false
        }
      : process.platform === 'win32'
        ? {
            command: process.env.ComSpec ?? 'cmd.exe',
            args: [buildWindowsCmdShimCommandLine(hostClaudeCommand(), args)],
            env: withCliRuntimeOnPath(
              hostClaudeCommand(),
              loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
            ),
            windowsVerbatimArguments: true
          }
        : {
            command: hostClaudeCommand(),
            args,
            env: withCliRuntimeOnPath(
              hostClaudeCommand(),
              loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
            ),
            windowsVerbatimArguments: false
          }
}
