import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import '@/assets/rich-markdown-link-bubble.css'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/react'
import { useCopyConfirmation } from '@/hooks/clipboard/use-copy-confirmation'
import { copyRichMarkdownLink } from './rich-markdown-link-clipboard'
import { Check, Copy, Pencil, Unlink } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { addViewportSizeChangeListener } from '@/lib/window-activity/viewport-size-change-listener'
import { isEditorAnchorVisible, observeAnchorAncestorVisibility } from './editor-anchor-visibility'
import { isLinkEditorShortcut } from './rich-markdown-link-editor-shortcut'

export type LinkBubbleState = {
  kind: 'markdown' | 'html-superscript'
  href: string
  left: number
  top: number
  copyEnabled: boolean
  label?: string
  targetRange?: { from: number; to: number }
  /** The selected words or the caret that a new link is for; it is set on the selection. */
  newLinkAt?: { from: number; to: number }
}

const LINK_BUBBLE_VIEWPORT_MARGIN = 8
const LINK_BUBBLE_MAX_WIDTH = 320
const LINK_BUBBLE_HEIGHT = 40

function hasRectChanged(initialRect: DOMRect, nextRect: DOMRect): boolean {
  return (
    Math.abs(nextRect.left - initialRect.left) > 0.5 ||
    Math.abs(nextRect.top - initialRect.top) > 0.5 ||
    Math.abs(nextRect.width - initialRect.width) > 0.5 ||
    Math.abs(nextRect.height - initialRect.height) > 0.5
  )
}

function getStableAnchorClassName(anchorElement: HTMLElement): string {
  return [...anchorElement.classList]
    .filter((className) => className !== 'rich-markdown-mod-held')
    .sort()
    .join(' ')
}

function clampDocumentBubblePosition(linkBubble: LinkBubbleState): React.CSSProperties {
  // Body portals escape editor clipping; clamp viewport edges so all actions remain reachable.
  const maxLeft = Math.max(
    LINK_BUBBLE_VIEWPORT_MARGIN,
    window.innerWidth - LINK_BUBBLE_MAX_WIDTH - LINK_BUBBLE_VIEWPORT_MARGIN
  )
  const maxTop = Math.max(
    LINK_BUBBLE_VIEWPORT_MARGIN,
    window.innerHeight - LINK_BUBBLE_HEIGHT - LINK_BUBBLE_VIEWPORT_MARGIN
  )
  return {
    position: 'fixed',
    left: Math.min(Math.max(linkBubble.left, LINK_BUBBLE_VIEWPORT_MARGIN), maxLeft),
    top: Math.min(Math.max(linkBubble.top, LINK_BUBBLE_VIEWPORT_MARGIN), maxTop)
  }
}

export function getLinkBubblePosition(
  editor: Editor,
  rootEl: HTMLElement | null,
  at = editor.state.selection.from
): { left: number; top: number } | null {
  try {
    const coords = editor.view.coordsAtPos(at)
    if (!rootEl) {
      return null
    }
    return {
      left: coords.left,
      top: coords.bottom + 4
    }
  } catch {
    return null
  }
}

function LinkEditInput({
  initialHref,
  onSave,
  onCancel
}: {
  initialHref: string
  onSave: (href: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [value, setValue] = useState(initialHref)
  const setInputElement = useCallback((input: HTMLInputElement | null) => {
    if (!input) {
      return
    }
    // Select the URL on entry to edit mode only; reselection on updates would interrupt typing.
    input.focus()
    input.select()
  }, [])

  return (
    <ImeInput
      ref={setInputElement}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          onSave(value.trim())
        }
        if (isLinkEditorShortcut(e.nativeEvent, getShortcutPlatform())) {
          e.preventDefault()
          onCancel()
        }
      }}
      placeholder={t(
        'auto.components.editor.RichMarkdownLinkBubble.7b0b945fdc',
        'Paste or type a link…'
      )}
      className="rich-markdown-link-input"
    />
  )
}

type RichMarkdownLinkBubbleProps = {
  anchorElement: HTMLElement | null
  linkBubble: LinkBubbleState
  isEditing: boolean
  readOnly?: boolean
  onDismiss: () => void
  onSave: (href: string) => void
  onRemove: () => void
  onEditStart: () => void
  onEditCancel: () => void
  onPointerEnter?: React.PointerEventHandler<HTMLDivElement>
  onPointerLeave?: React.PointerEventHandler<HTMLDivElement>
  ownerId?: string
  portalToDocument?: boolean
}

function selectLinkBubbleUrlText(event: React.MouseEvent<HTMLSpanElement>): void {
  const selection = event.currentTarget.ownerDocument.getSelection()
  if (!selection) {
    return
  }
  event.preventDefault()
  const range = event.currentTarget.ownerDocument.createRange()
  range.selectNodeContents(event.currentTarget)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function RichMarkdownLinkBubble({
  anchorElement,
  linkBubble,
  isEditing,
  readOnly = false,
  onDismiss,
  onSave,
  onRemove,
  onEditStart,
  onEditCancel,
  onPointerEnter,
  onPointerLeave,
  ownerId,
  portalToDocument = false
}: RichMarkdownLinkBubbleProps): React.JSX.Element {
  const t = useTranslate()
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const onDismissRef = useRef(onDismiss)
  const escapeKeyStateRef = useRef({ anchorElement, isEditing, readOnly, onEditCancel })
  useLayoutEffect(() => {
    onDismissRef.current = onDismiss
    escapeKeyStateRef.current = { anchorElement, isEditing, readOnly, onEditCancel }
  })

  useEffect(() => {
    // Capture ahead of wrapping Radix dialogs so Escape cancels or dismisses the bubble first.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
        return
      }
      const target = event.target
      if (!(target instanceof Node) || !bubbleRef.current?.contains(target)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) {
        return
      }
      const state = escapeKeyStateRef.current
      if (state.isEditing && !state.readOnly) {
        state.onEditCancel()
        return
      }
      onDismissRef.current()
      state.anchorElement?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!anchorElement || !isEditorAnchorVisible(anchorElement)) {
      onDismissRef.current()
      return
    }

    const dismiss = (): void => onDismissRef.current()
    const dismissOutside = (event: Event): void => {
      const target = event.target
      if (
        target instanceof Node &&
        !anchorElement.contains(target) &&
        !bubbleRef.current?.contains(target)
      ) {
        dismiss()
      }
    }
    const initialRect = anchorElement.getBoundingClientRect()
    const initialAnchorClassName = getStableAnchorClassName(anchorElement)
    const dismissIfLayoutInvalidated = (mutations: MutationRecord[] = []): void => {
      const anchorStyleChanged = mutations.some(
        (mutation) => mutation.target === anchorElement && mutation.attributeName === 'style'
      )
      if (
        !isEditorAnchorVisible(anchorElement) ||
        hasRectChanged(initialRect, anchorElement.getBoundingClientRect()) ||
        getStableAnchorClassName(anchorElement) !== initialAnchorClassName ||
        anchorStyleChanged
      ) {
        dismiss()
      }
    }
    const resizeObserver = new ResizeObserver(() => {
      dismissIfLayoutInvalidated()
    })
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || !isEditorAnchorVisible(anchorElement)) {
        dismiss()
      }
    })
    const mutationObserver = new MutationObserver(dismissIfLayoutInvalidated)
    const dismissOnScroll = (event: Event): void => {
      const target = event.target
      // Caret-driven input scrolling stays inside the bubble; only outside scroll invalidates document position.
      if (target instanceof Node && bubbleRef.current?.contains(target)) {
        return
      }
      dismiss()
    }

    resizeObserver.observe(anchorElement)
    intersectionObserver.observe(anchorElement)
    observeAnchorAncestorVisibility(mutationObserver, anchorElement)
    window.addEventListener('pointerdown', dismissOutside, true)
    window.addEventListener('focusin', dismissOutside, true)
    window.addEventListener('scroll', dismissOnScroll, true)
    // Ignore resize events without dimension changes, such as main-window reveal reflow.
    const removeViewportListener = addViewportSizeChangeListener(dismiss)
    return () => {
      resizeObserver.disconnect()
      intersectionObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('pointerdown', dismissOutside, true)
      window.removeEventListener('focusin', dismissOutside, true)
      window.removeEventListener('scroll', dismissOnScroll, true)
      removeViewportListener()
    }
  }, [anchorElement])

  const anchorRect = anchorElement?.getBoundingClientRect()
  const positionStyle: React.CSSProperties = portalToDocument
    ? clampDocumentBubblePosition(linkBubble)
    : {
        position: 'absolute',
        left: linkBubble.left - (anchorRect?.left ?? 0),
        top: linkBubble.top - (anchorRect?.top ?? 0)
      }

  const bubble = (
    <div
      ref={bubbleRef}
      className="rich-markdown-link-bubble"
      data-rich-markdown-link-bubble=""
      data-rich-markdown-link-bubble-owner={ownerId}
      style={positionStyle}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onMouseDown={(e) => {
        // Keep button clicks from blurring the editor while allowing inputs and URL text selection.
        if (
          !(e.target instanceof HTMLInputElement) &&
          !(e.target instanceof Element && e.target.closest('[data-rich-markdown-link-url]'))
        ) {
          e.preventDefault()
        }
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
          return
        }
        const buttons = Array.from(
          bubbleRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []
        )
        const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement)
        if (currentIndex === -1 || buttons.length === 0) {
          return
        }
        event.preventDefault()
        const direction = event.key === 'ArrowRight' ? 1 : -1
        buttons[(currentIndex + direction + buttons.length) % buttons.length]?.focus()
      }}
    >
      {isEditing && !readOnly ? (
        <LinkEditInput initialHref={linkBubble.href} onSave={onSave} onCancel={onEditCancel} />
      ) : (
        <>
          <span
            className="rich-markdown-link-url"
            data-rich-markdown-link-url=""
            tabIndex={-1}
            title={linkBubble.href}
            onDoubleClick={selectLinkBubbleUrlText}
          >
            {linkBubble.href}
          </span>
          <LinkCopyAction
            key={linkBubble.href}
            href={linkBubble.href}
            enabled={linkBubble.copyEnabled}
          />
          {linkBubble.kind === 'markdown' && !readOnly ? (
            <>
              <LinkBubbleAction
                label={t('auto.components.editor.RichMarkdownLinkBubble.cdfe166f6f', 'Edit link')}
                onClick={onEditStart}
              >
                <Pencil size={14} />
              </LinkBubbleAction>
              <LinkBubbleAction
                label={t('auto.components.editor.RichMarkdownLinkBubble.1c99b726e0', 'Remove link')}
                onClick={onRemove}
              >
                <Unlink size={14} />
              </LinkBubbleAction>
            </>
          ) : null}
        </>
      )}
    </div>
  )

  // Portal URL actions above the sidebar because editor panes clip at the workbench boundary.
  return portalToDocument ? createPortal(bubble, document.body) : bubble
}

function LinkCopyAction({ href, enabled }: { href: string; enabled: boolean }): React.JSX.Element {
  const t = useTranslate()
  const { beginCopy, message, statusRegion } = useCopyConfirmation()
  return (
    <>
      <LinkBubbleAction
        label={message ?? t('auto.components.editor.RichMarkdownLinkBubble.copyLink', 'Copy link')}
        disabled={!enabled || !href}
        onClick={() => void copyRichMarkdownLink(href, beginCopy())}
      >
        {message ? <Check size={14} className="text-status-success" /> : <Copy size={14} />}
      </LinkBubbleAction>
      {statusRegion}
    </>
  )
}

function LinkBubbleAction({
  children,
  disabled = false,
  label,
  onClick
}: {
  children: React.ReactNode
  disabled?: boolean
  label: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="rich-markdown-link-button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
