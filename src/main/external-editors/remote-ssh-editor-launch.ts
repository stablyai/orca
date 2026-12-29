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
    // VS Code treats a dotted remote folder name as a file without a trailing slash.
    const looksLikeFile = posix.basename(pathValue).includes('.')
    const remotePath =
      options.targetIsDirectory === true && looksLikeFile && !pathValue.endsWith('/')
        ? `${pathValue}/`
        : pathValue
    spawnArgs = ['--remote', `ssh-remote+${authority.authority}`, remotePath]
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
