import React from 'react'
import type { IRange } from 'monaco-editor'
import { Copy, ExternalLink } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { getRuntimeGitDiff } from '@/runtime/source-control/git/runtime-git-diff-client'
import { getRuntimeGitRemoteFileUrl } from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { mapBufferRangeToHead } from '../blame/blame-line-mapping'
import { formatPathLineReference } from '../contextual-copy/line-copy-path'
import { beginAsyncClipboardCopy } from '@/lib/clipboard/copy-clipboard-text'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { useTranslate } from '@/i18n/use-translate'
import { getRemoteUrlLineRange } from '../contextual-copy/selection-copy'
import { resolveRemoteFileUrlTarget } from './remote-file-url-target'

type MonacoGutterContextMenuProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onRestoreFocus: () => void
  getLines: () => string[] | undefined
  point: { x: number; y: number }
  line: number
  selection: IRange | null
  fileId: string
  filePath: string
  relativePath: string
  worktreeId?: string
}

export function MonacoGutterContextMenu({
  open,
  onOpenChange,
  onRestoreFocus,
  getLines,
  point,
  line,
  selection,
  fileId,
  filePath,
  relativePath,
  worktreeId
}: MonacoGutterContextMenuProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none fixed size-px opacity-0"
          style={{ left: point.x, top: point.y }}
          // Radix refocuses the trigger after Escape or an item, not after outside clicks; hand that focus to the editor.
          onFocus={onRestoreFocus}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent sideOffset={0} align="start">
        <DropdownMenuItem
          onSelect={() => {
            const state = useAppStore.getState()
            const file = state.openFiles.find((openFile) => openFile.id === fileId)
            const owner = file ? getOpenFileRevealOwner(state, file) : 'unresolved'
            void window.api.ui.writeClipboardText(
              formatPathLineReference(formatClipboardFilePath(filePath, owner), line)
            )
          }}
        >
          <Copy className="w-3.5 h-3.5 mr-1.5" />
          {t('auto.components.editor.MonacoGutterContextMenu.4eaa991bde', 'Copy Path to Line')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            window.api.ui.writeClipboardText(formatPathLineReference(relativePath, line))
          }
        >
          <Copy className="w-3.5 h-3.5 mr-1.5" />
          {t('auto.components.editor.MonacoGutterContextMenu.2e0b1cdc05', 'Copy Rel. Path to Line')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={async () => {
            const state = useAppStore.getState()
            // Conflict overview editors may carry a synthetic id; fall back only within this owner.
            const activeFile =
              state.openFiles.find((file) => file.id === fileId) ??
              (worktreeId
                ? state.openFiles.find(
                    (file) => file.filePath === filePath && file.worktreeId === worktreeId
                  )
                : undefined)
            if (!activeFile) {
              return
            }
            const resolved = resolveRemoteFileUrlTarget(state, activeFile, relativePath)
            if (!resolved) {
              return
            }
            const isCurrent = beginAsyncClipboardCopy()
            const range = getRemoteUrlLineRange(line, selection)
            const lines = getLines()
            // The link shows committed code, where local edits have not moved the lines yet.
            const head = await getRuntimeGitDiff(
              resolved.git,
              { filePath: resolved.relativePath, staged: false, compareAgainstHead: true },
              { wakeWslDistro: true }
            ).catch(() => null)
            const url = await getRuntimeGitRemoteFileUrl(resolved.git, {
              relativePath: resolved.relativePath,
              ...(lines && head?.kind === 'text'
                ? mapBufferRangeToHead(head.originalContent, lines, range)
                : range)
            })
            if (url && isCurrent()) {
              window.api.ui.writeClipboardText(url)
            }
          }}
        >
          <ExternalLink className="w-3.5 h-3.5 mr-1.5" />
          {t('auto.components.editor.MonacoGutterContextMenu.7b57b1b468', 'Copy Remote URL')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
