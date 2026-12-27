import { existsSync } from 'node:fs'
import { EXTERNAL_TERMINAL_CWD_PLACEHOLDER } from '#shared/terminal/external-terminal-settings'
import {
  buildShellCommandLaunchSpec,
  escapePathForShell,
  resolveExternalEditorLaunchSpec,
  type ExternalEditorLaunchSpec
} from './external-editor-launch'

const QUOTED_CWD_PLACEHOLDER_PATTERN = /(?:"\{cwd\}"|'\{cwd\}'|\{cwd\})/g

/** Resolves an external terminal command template (with optional `{cwd}`) into a launch spec. */
export function resolveExternalTerminalLaunchSpec(
  command: string | undefined,
  pathValue: string,
  options: {
    platform?: NodeJS.Platform
    fileExists?: (path: string) => boolean
    wslSharePath?: string
  } = {}
): ExternalEditorLaunchSpec | null {
  const trimmed = command?.trim() ?? ''
  if (!trimmed) {
    return null
  }
  const platform = options.platform ?? process.platform
  if (!trimmed.includes(EXTERNAL_TERMINAL_CWD_PLACEHOLDER)) {
    return resolveExternalEditorLaunchSpec(trimmed, pathValue, {
      platform,
      fileExists: options.fileExists ?? existsSync,
      wslSharePath: options.wslSharePath
    })
  }
  const quotedPath = escapePathForShell(pathValue, platform)
  // Avoid double-quoting when users wrap `{cwd}` in quotes inside the template.
  const shellCommand = trimmed.replace(QUOTED_CWD_PLACEHOLDER_PATTERN, () => quotedPath)
  return buildShellCommandLaunchSpec(shellCommand, platform)
}
