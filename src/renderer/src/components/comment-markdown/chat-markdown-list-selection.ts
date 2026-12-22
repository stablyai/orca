import type { ClipboardEvent } from 'react'
import { copyMarkdownListSelection } from '../../../../shared/markdown/markdown-list-selection-copy'

export function copyChatListSelection(event: ClipboardEvent<HTMLDivElement>): void {
  copyMarkdownListSelection(event, event.currentTarget)
}
