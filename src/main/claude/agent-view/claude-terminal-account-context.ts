import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DaemonClaudeAccountEnvironment } from '../../daemon/protocol/daemon-hello-protocol'
import { extractLeadingEnvAssignments } from '../../../shared/shell/launch/command-environment'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import { claudeConfigDirEnvPatch } from '../structured/launch/claude-config-dir-pin'
import { withClaudeAgentViewPlugin } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import { findClaudeExecutableIndex } from '../../../shared/agent-launch/startup/agent-resume-launch-command'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { parseWslUncPath, toLinuxPath } from '../../../shared/file-access/wsl-paths'
import type { ClaudeCliLaunch } from '../cli-capabilities/claude-cli-flag-support'
import { claudeTerminalCommandExecutable } from './claude-terminal-command-executable'

export type TerminalLaunch = {
  inheritedAccountEnv?: DaemonClaudeAccountEnvironment | null
  envToDelete?: readonly string[]
  command?: string
  cwd?: string
  env: Record<string, string>
  shell: AgentStartupShell
  wsl?: { distro?: string }
}

export function claudeTerminalAccountContext(
  input: TerminalLaunch,
  requireDirectCommand = true
): ClaudeCliLaunch | null {
  const base = { ...process.env }
  if (input.inheritedAccountEnv !== undefined) {
    for (const key of Object.keys(base)) {
      if (['CLAUDE_CONFIG_DIR', 'WSLENV', 'HOME', 'USERPROFILE'].includes(key.toUpperCase())) {
        delete base[key]
      }
    }
    Object.assign(base, input.inheritedAccountEnv)
  }
  const inherited = { ...base, ...input.env }
  for (const key of input.envToDelete ?? []) {
    delete inherited[key]
  }
  let command = 'claude'
  const env: Record<string, string> = input.wsl
    ? {}
    : Object.fromEntries(
        Object.entries(inherited).filter(
          (entry): entry is [string, string] => entry[1] !== undefined
        )
      )
  // The login-shell folder carries startup-file exports; a daemon's diverging value is its own start's.
  if (
    (input.inheritedAccountEnv === undefined ||
      (input.inheritedAccountEnv !== null &&
        input.inheritedAccountEnv.CLAUDE_CONFIG_DIR === process.env.CLAUDE_CONFIG_DIR)) &&
    !input.wsl &&
    input.env.ORCA_CLAUDE_CONFIG_DIR &&
    !input.envToDelete?.includes('CLAUDE_CONFIG_DIR')
  ) {
    Object.assign(env, claudeConfigDirEnvPatch(input.env.ORCA_CLAUDE_CONFIG_DIR, { env }))
  }
  if (input.wsl) {
    for (const token of inherited.WSLENV?.split(':') ?? []) {
      const [key, flags = ''] = token.split('/')
      if (
        !flags.includes('w') &&
        !['PATH', 'HOME', 'TMP', 'TEMP'].includes(key) &&
        inherited[key] !== undefined
      ) {
        env[key] = inherited[key]!
      }
    }
    const configDirection = inherited.WSLENV?.split(':')
      .find((token) => token.split('/')[0] === 'CLAUDE_CONFIG_DIR')
      ?.split('/')[1]
    if (inherited.CLAUDE_CONFIG_DIR && !configDirection?.includes('w')) {
      env.CLAUDE_CONFIG_DIR = inherited.CLAUDE_CONFIG_DIR
    }
    env.WSLENV = inherited.WSLENV ?? ''
  }
  const startupCommand = resolveSetupAgentSequenceLaunchCommand(input.env, input.command)
  if (startupCommand) {
    const direct =
      withClaudeAgentViewPlugin(startupCommand, 'orca-probe', input.shell) !== startupCommand
    if (requireDirectCommand && !direct) {
      return null
    }
    const parsed = tokenizeStartupCommand(startupCommand, input.shell)
    if (parsed.ok) {
      if (input.shell === 'posix') {
        const outer = extractLeadingEnvAssignments(parsed.tokens)
        const inner =
          outer.rest[0]?.split('/').at(-1) === 'env'
            ? extractLeadingEnvAssignments(outer.rest.slice(1))
            : undefined
        const rest = (inner ?? outer).rest
        const prefixCount = parsed.tokens.length - rest.length
        const span = parsed.spans[prefixCount]
        const raw = span && startupCommand.slice(span.start, span.end)
        const executable = claudeTerminalCommandExecutable(raw, input.shell)
        const assignments = { ...outer.env, ...inner?.env }
        const identity = ['CLAUDE_CONFIG_DIR', 'HOME', ...(input.wsl ? ['WSLENV'] : [])]
        if (
          executable &&
          findClaudeExecutableIndex([executable], input.shell) === 0 &&
          !parsed.spans.slice(0, prefixCount).some((span) => span.divergesFromShell)
        ) {
          const expands = (value: string): boolean => /[$`]|(?:^|:)~/.test(value)
          if (
            identity.some(
              (key) =>
                assignments[key] !== undefined && (key === 'HOME' || expands(assignments[key]))
            )
          ) {
            return null
          }
          const knownAssignments = Object.fromEntries(
            Object.entries(assignments).filter(([, value]) => !expands(value))
          )
          Object.assign(env, knownAssignments)
          if (input.wsl) {
            env.WSLENV =
              env.WSLENV?.split(':')
                .filter((token) => !Object.hasOwn(assignments, token.split('/')[0]))
                .join(':') ?? ''
          }
        } else if (
          identity.some((key) => assignments[key] !== undefined) &&
          !parsed.spans.slice(prefixCount).some((s) => {
            const token = startupCommand.slice(s.start, s.end)
            return !token.startsWith("'") && !token.startsWith('"') && /[;&|\n]/.test(token)
          })
        ) {
          // Wrapped commands that override account identity cannot be attributed to the inherited folder.
          return null
        }
      }
      if (direct) {
        command = parsed.tokens[findClaudeExecutableIndex(parsed.tokens, input.shell)]
      }
    }
  }
  if (input.inheritedAccountEnv === null && !env.CLAUDE_CONFIG_DIR) {
    return null
  }
  const unc = input.cwd ? parseWslUncPath(input.cwd) : null
  const distro = unc?.distro ?? input.wsl?.distro
  const cwd =
    input.wsl && input.cwd
      ? (unc?.linuxPath ?? toLinuxPath(input.cwd))
      : (input.cwd ?? process.cwd())
  const wslConfigWindowsOnly =
    input.wsl &&
    env.WSLENV?.split(':').some(
      (token) => token.split('/')[0] === 'CLAUDE_CONFIG_DIR' && token.split('/')[1]?.includes('w')
    )
  if (
    input.wsl &&
    (wslConfigWindowsOnly ||
      !cwd.startsWith('/') ||
      !(env.CLAUDE_CONFIG_DIR || input.env.ORCA_CLAUDE_CONFIG_DIR))
  ) {
    return null
  }
  const configured = env.CLAUDE_CONFIG_DIR || input.env.ORCA_CLAUDE_CONFIG_DIR
  const translatesConfig =
    input.wsl &&
    env.WSLENV?.split(':').some(
      (token) => token.split('/')[0] === 'CLAUDE_CONFIG_DIR' && token.split('/')[1]?.includes('p')
    )
  const guestConfig = translatesConfig && configured ? toLinuxPath(configured) : configured
  if (input.wsl && !translatesConfig && guestConfig && !env.CLAUDE_CONFIG_DIR) {
    // The guest restores only PATH and HOME, so the probe must be told the folder it is keyed by.
    env.CLAUDE_CONFIG_DIR = guestConfig
  }
  return {
    command,
    cwd,
    env,
    ...(!input.wsl
      ? {
          accountConfigDir:
            env.CLAUDE_CONFIG_DIR?.trim() ||
            join(env.HOME || env.USERPROFILE || homedir(), '.claude')
        }
      : {}),
    ...(input.wsl
      ? {
          hostKey: `wsl:${distro ?? 'default'}`,
          accountConfigDir: guestConfig
        }
      : {})
  }
}
