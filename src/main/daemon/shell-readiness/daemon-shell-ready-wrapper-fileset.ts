import { join } from 'node:path'
import {
  buildFishVendorConfWrapperFile,
  getFishVendorConfSnippetPath
} from '../../pty/shell-startup/fish-xdg-data-dirs-handoff'
import {
  ZSH_WRAPPER_DIR_MARKER_CONTENT,
  ZSH_WRAPPER_DIR_MARKER_FILE
} from '../../pty/shell-startup/shell-templates'
import type { ShellWrapperFile } from '../../pty/shell-startup/shell-wrapper-file-writer'
import { buildZshStartupHook } from '../../pty/shell-startup/zsh-startup-wrapper-builder'
import { getDaemonBashShellReadyRcfileContent } from './daemon-bash-shell-ready-rcfile'
import { getDaemonZshWrapperSpec } from './daemon-zsh-shell-ready-wrapper-spec'
import { getFishShellReadyInitCommand } from '../../pty/shell-startup/shell-templates'
import { getFishCodexShellLaunchPreflight } from '../../../shared/shell/launch/agents/codex-shell-function'
import { getFishClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import { SHELL_READY_MARKER } from './daemon-shell-ready-marker'

/**
 * What app-written wrappers and the daemon running them must agree on: the ready marker, the env
 * names the daemon sets for wrappers (`ORCA_SHELL_FEATURES` and its values, the startup-command,
 * `ORCA_ORIG_ZDOTDIR` and fish `XDG_DATA_DIRS` prefix names), and the reports wrappers print. Bump it
 * with any change to those (the contract test pins them); a daemon then runs its own wrappers.
 */
export const SHELL_WRAPPER_CONTRACT = '1'

export function getShellWrapperContractPath(root: string): string {
  return join(root, 'contract')
}

/** Fish startup init (the `-C` text) as files, so a kept daemon can run a newer app's. */
export function getFishStartupInitPath(root: string, emitReadyMarker: boolean): string {
  return join(root, 'fish', emitReadyMarker ? 'orca-startup-ready.fish' : 'orca-startup.fish')
}

export function buildFishStartupInit(emitReadyMarker: boolean): string {
  return `${getFishShellReadyInitCommand(SHELL_READY_MARKER, emitReadyMarker)}\n${getFishCodexShellLaunchPreflight() + getFishClaudeShellFunction()}`
}

/** Let existence checks avoid regenerating wrapper bytes. */
export function getDaemonShellReadyWrapperPaths(root: string): readonly string[] {
  const zshDir = join(root, 'zsh')
  return [
    join(zshDir, '.zshenv'),
    join(zshDir, ZSH_WRAPPER_DIR_MARKER_FILE),
    join(root, 'bash', 'rcfile'),
    getFishVendorConfSnippetPath(root),
    getFishStartupInitPath(root, true),
    getFishStartupInitPath(root, false),
    // Written last, so a tree cut short by a crash or full disk is rewritten rather than trusted.
    getShellWrapperContractPath(root)
  ]
}

// The .zshenv hook restores ZDOTDIR so later startup files come from the user's directory.
export function buildDaemonShellReadyWrapperFiles(root: string): readonly ShellWrapperFile[] {
  const [zshEnvPath, zshMarkerPath, bashRcfilePath] = getDaemonShellReadyWrapperPaths(root)
  return [
    [zshEnvPath, buildZshStartupHook(getDaemonZshWrapperSpec())],
    [zshMarkerPath, ZSH_WRAPPER_DIR_MARKER_CONTENT],
    [bashRcfilePath, getDaemonBashShellReadyRcfileContent()],
    buildFishVendorConfWrapperFile(root),
    [getFishStartupInitPath(root, true), buildFishStartupInit(true)],
    [getFishStartupInitPath(root, false), buildFishStartupInit(false)],
    [getShellWrapperContractPath(root), SHELL_WRAPPER_CONTRACT]
  ]
}
