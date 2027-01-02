import React from 'react'
import type { IRange } from 'monaco-editor'
import { Copy, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { getRuntimeGitRemoteFileUrl } from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { mapBufferRangeToHead } from '../blame/blame-line-mapping'
import { formatPathLineReference } from '../contextual-copy/line-copy-path'
import { beginAsyncClipboardCopy, copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { useTranslate } from '@/i18n/use-translate'
import { getRemoteUrlLineRange } from '../contextual-copy/selection-copy'
import { readCommittedText } from './committed-file-text'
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
            void copyPathText(
              formatPathLineReference(formatClipboardFilePath(filePath, owner), line)
            )
          }}
        >
          <Copy className="w-3.5 h-3.5 mr-1.5" />
          {t('auto.components.editor.MonacoGutterContextMenu.4eaa991bde', 'Copy Path to Line')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => void copyPathText(formatPathLineReference(relativePath, line))}
        >
          <Copy className="w-3.5 h-3.5 mr-1.5" />
          {t('auto.components.editor.MonacoGutterContextMenu.2e0b1cdc05', 'Copy Rel. Path to Line')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={async () => {
            const copyFailed = t(
              'auto.components.editor.richMarkdownLinkClipboard.copyLinkFailed',
              'Failed to copy link'
            )
            const state = useAppStore.getState()
            // Conflict overview editors may carry a synthetic id; fall back only within this owner.
            const activeFile =
              state.openFiles.find((file) => file.id === fileId) ??
              (worktreeId
                ? state.openFiles.find(
                    (file) => file.filePath === filePath && file.worktreeId === worktreeId
                  )
                : undefined)
            const resolved =
              activeFile && resolveRemoteFileUrlTarget(state, activeFile, relativePath)
            if (!resolved) {
              toast.error(copyFailed)
              return
            }
            const isCurrent = beginAsyncClipboardCopy()
            const range = getRemoteUrlLineRange(line, selection)
            const lines = getLines()
            // The link shows committed code, where local edits have not moved the lines yet.
            const headText = await readCommittedText(resolved.git, resolved.relativePath)
            const url = await getRuntimeGitRemoteFileUrl(resolved.git, {
              relativePath: resolved.relativePath,
              ...(lines && headText !== null ? mapBufferRangeToHead(headText, lines, range) : range)
            }).catch(() => undefined)
            if (!isCurrent()) {
              return
            }
            if (url) {
              await copyClipboardText({ text: url, failureMessage: copyFailed })
              return
            }
            toast.error(
              url === null
                ? t(
                    'auto.components.right.sidebar.SourceControl.04a5d7239b',
                    'This repository has no supported web remote'
                  )
                : copyFailed
            )
          }}
        >
          <ExternalLink className="w-3.5 h-3.5 mr-1.5" />
          {t('auto.components.editor.MonacoGutterContextMenu.7b57b1b468', 'Copy Remote URL')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
