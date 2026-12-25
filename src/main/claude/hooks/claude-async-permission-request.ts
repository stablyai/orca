import {
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HookCommandConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { POSIX_HOOK_ASYNC_FLAG } from '../../agent-hooks/installation/commands/posix-hook-command'
import { WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT } from '../../agent-hooks/installation/commands/windows-native-hook-executable'

// Why 130 s: a worker's request waits up to Orca's 122 s hold, past Claude's own 2:00 auto-block.
export const CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS = 130
const ANSWER_COMMAND_SUFFIX = ` ${WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT}`
const WINDOWS_ANSWERING_LAUNCHER =
  /\/agent-hooks\/(?:claude-hook\.cmd|orca-agent-hook\.exe claude)$/

/** Makes a direct Windows entry wait for and print Orca's answer. The encoded PowerShell launcher
 *  re-encodes a reply, and older cmd.exe guards are only matched, so neither waits. */
export function withWindowsPermissionAnswer(hook: HookCommandConfig): HookCommandConfig {
  const timeout = CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS
  if (hook.args) {
    return hook.args[0] === 'claude'
      ? { ...hook, args: [...hook.args, WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT], timeout }
      : hook
  }
  return WINDOWS_ANSWERING_LAUNCHER.test(hook.command)
    ? { ...hook, command: `${hook.command}${ANSWER_COMMAND_SUFFIX}`, timeout }
    : hook
}

/** A managed PermissionRequest entry the user made async prints `{}` first, never waits for an
 *  answer, and keeps the shared timeout: POSIX adds a flag, Windows drops the answer argument. */
export function withClaudeAsyncPermissionRequest(
  eventName: string,
  hook: HookCommandConfig,
  posixCommand: boolean
): HookCommandConfig {
  return eventName === 'PermissionRequest' && hook.async === true
    ? asyncForm(hook, posixCommand)
    : hook
}

/** The installed forms an event may take; async ones are appended so an index still names its launcher. */
export function claudeManagedHookForms(
  eventName: string,
  forms: HookCommandConfig[]
): HookCommandConfig[] {
  return eventName === 'PermissionRequest'
    ? [...forms, ...forms.map((form) => asyncForm(form))]
    : forms
}

function asyncForm(
  hook: HookCommandConfig,
  posixCommand = process.platform !== 'win32'
): HookCommandConfig {
  if (posixCommand) {
    return {
      ...hook,
      command: `${POSIX_HOOK_ASYNC_FLAG}${hook.command}`,
      timeout: MANAGED_HOOK_TIMEOUT_SECONDS
    }
  }
  return {
    ...hook,
    command: hook.command.endsWith(ANSWER_COMMAND_SUFFIX)
      ? hook.command.slice(0, -ANSWER_COMMAND_SUFFIX.length)
      : hook.command,
    ...(hook.args
      ? { args: hook.args.filter((arg) => arg !== WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT) }
      : {}),
    timeout: MANAGED_HOOK_TIMEOUT_SECONDS
  }
}
