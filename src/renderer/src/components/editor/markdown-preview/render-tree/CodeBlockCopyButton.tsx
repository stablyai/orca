import React, { useCallback, useMemo, useRef, useState } from 'react'
import { Copy, Check } from 'lucide-react'
import '@/assets/markdown-line-numbers.css'
import { useTranslate } from '@/i18n/use-translate'
import { toCodeClipboardText } from '@/lib/clipboard/clipboard-line-endings'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { formatCodeBlockLineNumbers } from '../../markdown/code-blocks/code-block-line-numbers'

type CodeBlockCopyButtonProps = React.HTMLAttributes<HTMLPreElement> & {
  children?: React.ReactNode
  wrapInPre?: boolean
  'data-line-number'?: number
}

export default function CodeBlockCopyButton({
  children,
  wrapInPre = true,
  ...props
}: CodeBlockCopyButtonProps): React.JSX.Element {
  const t = useTranslate()
  const showLineNumbers = useAppStoreKey(
    'settings',
    (settings) => settings?.markdownCodeBlockLineNumbers === true
  )
  const lineNumbers = useMemo(
    () =>
      showLineNumbers && wrapInPre
        ? // Fenced code ends with the newline before the closing fence; it starts no line.
          formatCodeBlockLineNumbers(extractCodeBlockText(children).replace(/\r?\n$/, ''))
        : null,
    [children, showLineNumbers, wrapInPre]
  )
  const [copied, setCopied] = useState(false)
  const copiedResetTimerRef = useRef<number | null>(null)
  // Clipboard IPC may settle after unmount; do not start an orphan reset timer.
  const isMountedRef = useRef(false)

  const clearCopiedResetTimer = useCallback((): void => {
    if (copiedResetTimerRef.current !== null) {
      window.clearTimeout(copiedResetTimerRef.current)
      copiedResetTimerRef.current = null
    }
  }, [])

  const setCopyButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      isMountedRef.current = node !== null
      if (node === null) {
        clearCopiedResetTimer()
      }
    },
    [clearCopiedResetTimer]
  )

  const handleCopy = useCallback(() => {
    void window.api.ui
      .writeClipboardText(toCodeClipboardText(extractCodeBlockText(children)))
      .then(() => {
        if (!isMountedRef.current) {
          return
        }
        clearCopiedResetTimer()
        setCopied(true)
        copiedResetTimerRef.current = window.setTimeout(() => {
          copiedResetTimerRef.current = null
          setCopied(false)
        }, 1500)
      })
      .catch(() => {
        // Clipboard permission failures must not disrupt the preview.
      })
  }, [children, clearCopiedResetTimer])

  return (
    <div
      className={wrapInPre ? 'code-block-wrapper' : 'code-block-wrapper code-block-wrapper-diagram'}
      data-line-number={wrapInPre ? undefined : props['data-line-number']}
    >
      {wrapInPre ? (
        <pre
          {...props}
          className={lineNumbers ? cn(props.className, 'has-code-line-numbers') : props.className}
        >
          {lineNumbers ? (
            <span
              className="code-block-line-numbers"
              aria-hidden="true"
              data-orca-export-hide="true"
              data-line-numbers={lineNumbers}
            />
          ) : null}
          {children}
        </pre>
      ) : (
        children
      )}
      <button
        ref={setCopyButtonRef}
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

// Extract raw text from react-markdown’s nested code children so the clipboard receives no markup.
function extractCodeBlockText(children: React.ReactNode): string {
  let text = ''
  React.Children.forEach(children, (child) => {
    if (React.isValidElement(child) && child.props) {
      const inner = (child.props as { children?: React.ReactNode }).children
      text += typeof inner === 'string' ? inner : extractText(inner)
    } else if (typeof child === 'string') {
      text += child
    }
  })
  return text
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
