import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { useAppStore } from '@/store/index'
import { canWorkspaceBrowserHostLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  ownedExternalLinkTarget,
  type ExternalLinkMenuTarget
} from '@/components/link-actions/external-link-menu-model'
import { parseHttpUrl } from '../../../../../../shared/shell/opening/external-browser-types'
import type { RichMarkdownHtmlSuperscriptLinkContext } from '../citations/rich-markdown-html-superscript-link-context'
import { isRichMarkdownLinkContextCommand } from '../commands/rich-markdown-context-command-routing'
import { getClickedAnyLinkHref } from './rich-markdown-link-dom-events'

let nextLinkContextTargetId = 0

function createLinkContextTargetId(): string {
  nextLinkContextTargetId += 1
  return `rich-markdown-link-${nextLinkContextTargetId}`
}

/** Reports a right-clicked web link to main's native menu, then opens it where that menu says. */
export function useRichMarkdownLinkContextMenu(
  editor: Editor | null,
  linkContext: RichMarkdownHtmlSuperscriptLinkContext
): void {
  const [targetId] = useState(createLinkContextTargetId)
  const capturedRef = useRef<ExternalLinkMenuTarget | null>(null)

  useEffect(() => {
    if (!editor) {
      return
    }
    const editorDom = editor.view.dom
    const resolveTarget = (event: MouseEvent): ExternalLinkMenuTarget | null => {
      // Reads the link mark or a citation's node, like a click does.
      const url = parseHttpUrl(getClickedAnyLinkHref(editor.view, event, linkContext))
      const { worktreeId, sourceOwner } = linkContext.getSnapshot()
      // Routing refuses an unknown owner, so the menu keeps only its editing items.
      if (!url || sourceOwner.kind === 'unknown') {
        return null
      }
      return ownedExternalLinkTarget(url, {
        worktreeId,
        sourceOwner,
        canOpenOwnedBrowser: canWorkspaceBrowserHostLink(
          useAppStore.getState(),
          worktreeId,
          sourceOwner
        )
      })
    }
    const captureTarget = (event: MouseEvent): void => {
      const target = resolveTarget(event)
      capturedRef.current = target
      window.api.ui.setRichMarkdownContextMenuLinkTarget(
        target
          ? {
              targetId,
              url: target.url,
              x: event.clientX,
              y: event.clientY,
              canOpenInOrca: target.canOpenInOrca
            }
          : null
      )
    }
    const capturePointerTarget = (event: PointerEvent): void => {
      if (event.button === 2) {
        captureTarget(event)
      }
    }
    const unsubscribe = window.api.ui.onRichMarkdownContextCommand((payload) => {
      if (!isRichMarkdownLinkContextCommand(payload.command) || payload.linkTargetId !== targetId) {
        return
      }
      const captured = capturedRef.current
      capturedRef.current = null
      if (!captured) {
        return
      }
      if (payload.command === 'open-link-in-orca-browser') {
        captured.open('orca')
      } else {
        captured.open('system', payload.browserId)
      }
    })
    editorDom.addEventListener('pointerdown', capturePointerTarget)
    editorDom.addEventListener('contextmenu', captureTarget)
    return () => {
      editorDom.removeEventListener('pointerdown', capturePointerTarget)
      editorDom.removeEventListener('contextmenu', captureTarget)
      unsubscribe()
    }
  }, [editor, linkContext, targetId])
}
