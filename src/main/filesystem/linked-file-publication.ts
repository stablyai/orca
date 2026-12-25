import { resolveCanonicalPluginWritePath } from '../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { writeFileAtomically } from './atomic-file-publication'

/** Replaces the file a link points to (a dotfiles repository), and keeps the link. */
export function writeLinkedFileAtomically(
  path: string,
  contents: string,
  options?: { mode?: number; beforeRename?: () => void }
): void {
  writeFileAtomically(resolveCanonicalPluginWritePath(path), contents, options)
}
