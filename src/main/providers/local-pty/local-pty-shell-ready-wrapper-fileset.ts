/** Caller-supplied root permits content-addressing the generated wrapper tree. */
import {
  buildFishVendorConfWrapperFile,
  getFishVendorConfSnippetPath
} from '../../pty/shell-startup/fish-xdg-data-dirs-handoff'
import {
  ZSH_WRAPPER_DIR_MARKER_CONTENT,
  ZSH_WRAPPER_DIR_MARKER_FILE
} from '../../pty/shell-startup/shell-templates'
import type { ShellWrapperFile } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildZshStartupHook,
  type ZshStartupHookSpec
} from '../../pty/shell-startup/zsh-startup-wrapper-builder'
import { getBashShellReadyRcfileContent } from './local-pty-shell-ready-bash-rcfile'
import { SH_WSL_ENV_FILE } from '../../wsl/filesystem/wsl-shell-cwd-report'
import { SHELL_READY_MARKER_ESCAPED } from './local-pty-shell-ready-marker'

/** Paths in the generated tree, kept separate so existence checks do not rebuild wrapper bytes. */
export function getLocalShellReadyWrapperPaths(root: string): readonly string[] {
  const zshDir = `${root}/zsh`
  return [
    `${zshDir}/.zshenv`,
    `${zshDir}/${ZSH_WRAPPER_DIR_MARKER_FILE}`,
    `${root}/bash/rcfile`,
    getFishVendorConfSnippetPath(root),
    `${root}/sh/env`
  ]
}

export function getLocalZshWrapperSpec(): ZshStartupHookSpec {
  return {
    headerLabel: 'Orca zsh shell-ready wrapper',
    readyMarkerEscaped: SHELL_READY_MARKER_ESCAPED,
    osc133CommandMarkers: true,
    startupCommandDelivery: true,
    overlayRestoreComment:
      "# Why: ~/.zshrc can export the user's default OpenCode config after spawn.",
    restores: {
      managedWslCli: true,
      wslPolytokenProfile: true,
      agentTeamsPath: true,
      remoteCliBinDir: false,
      codexHome: true
    }
  }
}

// Use slash paths in shell literals; path.join would introduce Windows backslash escapes and diverge from launch args.
// Only .zshenv is wrapped: it restores user ZDOTDIR before zsh reads the remaining startup files.
export function buildLocalShellReadyWrapperFiles(root: string): readonly ShellWrapperFile[] {
  const [zshEnvPath, zshMarkerPath, bashRcfilePath, , shEnvPath] =
    getLocalShellReadyWrapperPaths(root)
  return [
    [zshEnvPath, buildZshStartupHook(getLocalZshWrapperSpec())],
    [zshMarkerPath, ZSH_WRAPPER_DIR_MARKER_CONTENT],
    [bashRcfilePath, getBashShellReadyRcfileContent()],
    buildFishVendorConfWrapperFile(root),
    // Only a WSL bridge sh/dash/ash pane points ENV here.
    [shEnvPath, SH_WSL_ENV_FILE]
  ]
}
