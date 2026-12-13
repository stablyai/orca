import { useEffect, useRef } from 'react'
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

type CapturedLinkTarget = { x: number; y: number; target: ExternalLinkMenuTarget }

/** Reports a right-clicked web link to main's native menu, then opens it where that menu says. */
export function useRichMarkdownLinkContextMenu(
  editor: Editor | null,
  linkContext: Pick<RichMarkdownHtmlSuperscriptLinkContext, 'getSnapshot'>
): void {
  const capturedRef = useRef<CapturedLinkTarget | null>(null)

  useEffect(() => {
    if (!editor) {
      return
    }
    const editorDom = editor.view.dom
    const resolveTarget = (event: MouseEvent): ExternalLinkMenuTarget | null => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
      const url =
        anchor && editorDom.contains(anchor) ? parseHttpUrl(anchor.getAttribute('href')) : null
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
      const point = { x: event.clientX, y: event.clientY }
      capturedRef.current = target ? { ...point, target } : null
      window.api.ui.setRichMarkdownContextMenuLinkTarget(
        target ? { ...point, canOpenInOrca: target.canOpenInOrca } : null
      )
    }
    const capturePointerTarget = (event: PointerEvent): void => {
      if (event.button === 2) {
        captureTarget(event)
      }
    }
    const unsubscribe = window.api.ui.onRichMarkdownContextCommand((payload) => {
      if (!isRichMarkdownLinkContextCommand(payload.command)) {
        return
      }
      const captured = capturedRef.current
      capturedRef.current = null
      if (!captured || payload.x !== captured.x || payload.y !== captured.y) {
        return
      }
      if (payload.command === 'open-link-in-orca-browser') {
        captured.target.open('orca')
      } else {
        captured.target.open('system', payload.browserId)
      }
    })
    editorDom.addEventListener('pointerdown', capturePointerTarget)
    editorDom.addEventListener('contextmenu', captureTarget)
    return () => {
      editorDom.removeEventListener('pointerdown', capturePointerTarget)
      editorDom.removeEventListener('contextmenu', captureTarget)
      unsubscribe()
    }
  }, [editor, linkContext])
}
