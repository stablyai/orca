import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  createFileExplorerExclusionMatcher,
  isFileExplorerPathExcluded
} from '../tree/file-explorer-exclusions'

export function isRevealTargetHidden(
  path: string,
  root: string | null,
  patterns?: string
): boolean {
  return (
    !!root &&
    !!patterns &&
    isFileExplorerPathExcluded(path, root, createFileExplorerExclusionMatcher(patterns, root))
  )
}

export function notifyHiddenInlineTarget(): void {
  toast.error(
    translate(
      'fileExplorer.search.hiddenInlineTarget',
      'A file tree pattern hides this path. Edit the pattern in Settings › Appearance to continue.'
    )
  )
}
