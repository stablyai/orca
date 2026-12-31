import { posix } from 'node:path'
import {
  getRemoteSshEditorKind,
  isCursorLauncherExecutable
} from '#shared/editor/launch/remote-ssh-editor-launcher'
import type { ShellOpenExternalEditorResult } from '#shared/shell/opening/shell-open-types'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import {
  resolveExternalEditorExecutable,
  type ExternalEditorLaunchSpec
} from './external-editor-launch'
import { resolveVsCodeSshAuthority } from '../ssh/external-editors/vscode-ssh-authority'
import { resolveZedSshUrl } from '../ssh/external-editors/zed-ssh-url'

const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/

function hasGotoAmbiguousColon(pathValue: string): boolean {
  // VS Code's --goto parser keeps a Windows drive prefix intact, but other colons can be misread as :line[:column].
  const rest = WINDOWS_DRIVE_PREFIX.test(pathValue) ? pathValue.slice(2) : pathValue
  return rest.includes(':')
}

export async function resolveRemoteSshEditorLaunchSpec(
  command: string | undefined,
  pathValue: string,
  target: SshTarget,
  options: {
    platform?: NodeJS.Platform
    fileExists?: (path: string) => boolean
    targetIsDirectory?: boolean
  } = {}
): Promise<
  | { ok: true; launchSpec: ExternalEditorLaunchSpec }
  | Exclude<ShellOpenExternalEditorResult, { ok: true }>
> {
  const editorCommand = resolveExternalEditorExecutable(command, options)
  const editorKind = editorCommand ? getRemoteSshEditorKind(editorCommand) : null
  if (!editorCommand || !editorKind) {
    return { ok: false, reason: 'remote-editor-unsupported' }
  }
  let spawnArgs: string[]
  if (editorKind === 'zed') {
    const zedUrl = resolveZedSshUrl(target, pathValue)
    if (!zedUrl.ok) {
      return zedUrl
    }
    spawnArgs = [zedUrl.url]
  } else {
    const authority = await resolveVsCodeSshAuthority(target)
    if (!authority.ok) {
      return authority
    }
    // Editors never stat a remote path: a dot in its name means file, anything else means folder.
    const looksLikeFile = posix.basename(pathValue).includes('.')
    if (options.targetIsDirectory === true && looksLikeFile && !pathValue.endsWith('/')) {
      spawnArgs = ['--remote', `ssh-remote+${authority.authority}`, `${pathValue}/`]
    } else if (
      options.targetIsDirectory === false &&
      !looksLikeFile &&
      !pathValue.endsWith('/') &&
      !hasGotoAmbiguousColon(pathValue)
    ) {
      spawnArgs = ['--remote', `ssh-remote+${authority.authority}`, '--goto', pathValue]
    } else {
      spawnArgs = ['--remote', `ssh-remote+${authority.authority}`, pathValue]
    }
    // Cursor may reuse the last workbench; a new window preserves this workspace target.
    if (isCursorLauncherExecutable(editorCommand)) {
      spawnArgs.unshift('--new-window')
    }
  }
  return {
    ok: true,
    launchSpec: { kind: 'executable', hideWindowsConsole: true, spawnCmd: editorCommand, spawnArgs }
  }
}
