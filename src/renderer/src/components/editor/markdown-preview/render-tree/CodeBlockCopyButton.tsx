import React, { useCallback } from 'react'
import { Copy, Check } from 'lucide-react'
import { useCopiedMark } from '@/hooks/clipboard/use-copied-mark'
import { useTranslate } from '@/i18n/use-translate'
import {
  toCodeClipboardText,
  withoutRenderedCodeNewline
} from '@/lib/clipboard/clipboard-line-endings'

type CodeBlockCopyButtonProps = React.HTMLAttributes<HTMLPreElement> & {
  children?: React.ReactNode
  wrapInPre?: boolean
  hasRenderedNewline: boolean
}

export default function CodeBlockCopyButton({
  children,
  wrapInPre = true,
  hasRenderedNewline,
  ...props
}: CodeBlockCopyButtonProps): React.JSX.Element {
  const t = useTranslate()
  const { copied, copyButtonRef, showCopied } = useCopiedMark()

  const handleCopy = useCallback(() => {
    // Extract raw text from react-markdown’s nested code children so the clipboard receives no markup.
    let text = ''
    React.Children.forEach(children, (child) => {
      if (React.isValidElement(child) && child.props) {
        const inner = (child.props as { children?: React.ReactNode }).children
        text += typeof inner === 'string' ? inner : extractText(inner)
      } else if (typeof child === 'string') {
        text += child
      }
    })

    void window.api.ui
      .writeClipboardText(
        toCodeClipboardText(hasRenderedNewline ? withoutRenderedCodeNewline(text) : text)
      )
      .then(showCopied)
      .catch(() => {
        // Clipboard permission failures must not disrupt the preview.
      })
  }, [children, hasRenderedNewline, showCopied])

  return (
    <div
      className={wrapInPre ? 'code-block-wrapper' : 'code-block-wrapper code-block-wrapper-diagram'}
    >
      {wrapInPre ? <pre {...props}>{children}</pre> : children}
      <button
        ref={copyButtonRef}
        type="button"
        className="code-block-copy-btn"
        onClick={handleCopy}
        aria-label={t('auto.components.editor.CodeBlockCopyButton.1f9f4def45', 'Copy code')}
        title={t('auto.components.editor.CodeBlockCopyButton.1f9f4def45', 'Copy code')}
      >
        {copied ? (
          <>
            <Check size={14} />
            <span className="code-block-copy-label">
              {t('auto.components.editor.CodeBlockCopyButton.28921f5bf9', 'Copied')}
            </span>
          </>
        ) : (
          <Copy size={14} />
        )}
      </button>
    </div>
  )
}

function extractText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('')
  }
  if (React.isValidElement(node) && node.props) {
    return extractText((node.props as { children?: React.ReactNode }).children)
  }
  return ''
}
