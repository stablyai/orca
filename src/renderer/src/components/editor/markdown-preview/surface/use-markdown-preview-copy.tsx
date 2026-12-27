import { useState, type MouseEventHandler } from 'react'
import { Copy, FileText } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { DropdownMenuPointAnchor } from '@/components/ui/dropdown-menu-point-anchor'
import { preventSecondaryMenuSelection } from '@/components/ui/prevent-secondary-menu-selection'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import { selectedTextEdges } from '#shared/native-chat/input/quotes/selection-edge-walker'

type CopyTarget = { x: number; y: number; text: string; path: string; lines: string }

function lineAt(node: Text, offset: number, content: string): number | null {
  const block = node.parentElement?.closest<HTMLElement>('[data-copy-line], [data-source-line]')
  if (!block) {
    return null
  }
  const start = Number(block.dataset.copyLine ?? block.dataset.sourceLine)
  const pre = node.parentElement?.closest('pre')
  const codeOffset = Number(pre?.dataset.codeOffset)
  const fenced =
    Number.isInteger(codeOffset) &&
    (content.startsWith('```', codeOffset) || content.startsWith('~~~', codeOffset))
  // Markdown breaks leave a newline in the DOM. Visual wrapping adds none. Count only
  // the prefix of this block, including newlines split across syntax highlight spans.
  const prefix = document.createRange()
  prefix.selectNodeContents(pre ?? block)
  prefix.setEnd(node, offset)
  const line = start + Number(fenced) + (prefix.toString().match(/\r\n?|\n/g)?.length ?? 0)
  return Number.isInteger(start) && start > 0 && line <= Number(block.dataset.sourceEndLine ?? line)
    ? line
    : null
}

export function useMarkdownPreviewCopy(path: string | null, content: string) {
  const t = useTranslate()
  const [target, setTarget] = useState<CopyTarget | null>(null)
  const onContextMenu: MouseEventHandler<HTMLDivElement> = (event) => {
    if (
      !path ||
      isRuntimePathAbsolute(path) ||
      /[\r\n]/.test(path) ||
      path.split(/[\\/]/).includes('..') ||
      event.defaultPrevented ||
      (event.target instanceof Element &&
        event.target.closest('button, input, textarea, a, [contenteditable]'))
    ) {
      return
    }
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
      return
    }
    const range = selection.getRangeAt(0)
    if (!event.currentTarget.contains(range.commonAncestorContainer)) {
      return
    }
    const { clientX: x, clientY: y } = event
    if (
      (x || y) &&
      !Array.from(range.getClientRects()).some(
        (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
      )
    ) {
      return
    }
    const edges = selectedTextEdges(range)
    const text = selection.toString()
    if (!edges || !text.trim()) {
      return
    }
    const { first, last } = edges
    // A break emits <br> followed by a collapsed newline at the start of the next text node.
    const startOffset = first === range.startContainer ? range.startOffset : 0
    const start = lineAt(
      first,
      startOffset === 0 && first.data.startsWith('\n') && !first.parentElement?.closest('pre')
        ? 1
        : startOffset,
      content
    )
    // A full-line selection can include its terminating newline or end in the next block.
    const endOffset = last === range.endContainer ? range.endOffset : last.length
    const end = lineAt(
      last,
      last.data.slice(0, endOffset).replace(/(?:\r\n?|\n)$/, '').length,
      content
    )
    if (start === null || end === null || end < start) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    // Focus moves into the menu. Snapshot the text and location together before that happens.
    setTarget({ x, y, text, path, lines: `${start}-${end}` })
  }
  const copy = (text: string): void => {
    void copyClipboardText({
      text,
      failureMessage: t('browser.grabToast.copyFailed', "Couldn't copy")
    })
  }
  const copyMenu = target && (
    <DropdownMenu
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) {
          setTarget(null)
        }
      }}
    >
      <DropdownMenuPointAnchor x={target.x} y={target.y} />
      <DropdownMenuContent
        align="start"
        sideOffset={4}
        onPointerUpCapture={preventSecondaryMenuSelection}
      >
        <DropdownMenuItem onSelect={() => copy(target.text)}>
          <Copy />
          {t('common.copy', 'Copy')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => copy(`${target.path}(起止行号:${target.lines})\n${target.text}`)}
        >
          <FileText />
          {t('keybindings.title.258e7f75ec', 'Copy context')}
          <span className="ml-auto max-w-56 truncate text-xs text-muted-foreground">
            {target.path}:{target.lines}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return { onContextMenu, copyMenu }
}
