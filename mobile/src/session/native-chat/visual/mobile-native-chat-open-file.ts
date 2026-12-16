import { splitFilePathLineSuffix } from '../../../components/markdown/links/markdown-file-path-detection'
import {
  openMobileFileTap,
  type FileTapSessionTab,
  type OpenMobileFileTapOptions
} from '../../../files/session-documents/mobile-file-tap-open'

export type OpenMobileNativeChatFileTapOptions<T extends FileTapSessionTab> = Omit<
  OpenMobileFileTapOptions<T>,
  'terminalHandle' | 'candidates'
> & { pathText: string; pathKind?: 'literal' }

// Resolve chat citations from the chat's own folder (`cwd`, the workspace root when unset), never a
// live terminal's cwd, which would misplace them. Preserve path:line:column locations.
export function openMobileNativeChatFileTap<T extends FileTapSessionTab>(
  options: OpenMobileNativeChatFileTapOptions<T>
): void {
  const { pathText, pathKind, ...rest } = options
  const { path, line, column } = splitFilePathLineSuffix(pathText, pathKind)
  openMobileFileTap<T>({ ...rest, candidates: [{ pathText: path, line, column }] })
}
