// @protected-copy: preserve code controls used by approval prompts.
import React, { useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Play, WrapText } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { withoutRenderedCodeNewline } from '@/lib/clipboard/clipboard-line-endings'
import { getCodeFenceLanguageLabel } from './code-fence-language-label'
import { NativeChatCopyButton } from '../../messages/actions/NativeChatCopyButton'
import { NativeChatMarkdownCodeBlockContext } from '../native-chat-markdown-code-block-context'
import {
  NativeChatDisclosureContext,
  useNativeChatDisclosure
} from '../../messages/disclosure/native-chat-disclosure-store'
import { NativeChatHighlightedCode } from './NativeChatHighlightedCode'
import { NativeChatHtmlPreview, NativeChatHtmlViewToggle } from './NativeChatHtmlPreview'
import { isHtmlDocumentCodeBlock } from '../../../../../../shared/markdown/html-document-fences'
import { useNativeChatFindInDrawnSource } from '../../viewport/find/NativeChatFindDrawnSource'
import { observeTranscriptVisibility } from '../../media/images/native-chat-image-visibility'
import { useNativeChatHostSetupView } from '../../host-access/native-chat-host-setup'
import {
  startNativeChatCodeBlockRun,
  useNativeChatCodeBlockRun
} from '../../host-access/native-chat-code-block-run'
import { codeBlockTerminalScript } from '#shared/code-block-terminal-script'
import { NativeChatCodeBlockRunOutput } from './NativeChatCodeBlockRunOutput'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'

/** Code fences need their own copy target rather than the whole chat message. */
export function NativeChatCodeBlock({
  children,
  language,
  sourceLine,
  fenceClosed = false,
  plain = false,
  deferHighlight = false,
  runnable = false
}: {
  children?: React.ReactNode
  language?: string
  sourceLine?: number
  fenceClosed?: boolean
  plain?: boolean
  /** Color only once on screen (an item's clamped, unvirtualized text); chat colors at once. */
  deferHighlight?: boolean
  /** Only an agent's own reply offers Play; approval prompts and notices never do. */
  runnable?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const code = extractCodeText(children)
  const { rowKey, growing } = useContext(NativeChatMarkdownCodeBlockContext)
  // Keep wrap state in the transcript store so windowing and streaming block recuts cannot reset it; never persist it.
  const blockKey =
    rowKey === undefined || sourceLine === undefined ? undefined : `${rowKey}:${sourceLine}`
  const { open: wrapped, setOpen: setWrapped } = useNativeChatDisclosure(
    blockKey && `code-wrap:${blockKey}`,
    false
  )
  const htmlDocument = !plain && isHtmlDocumentCodeBlock(language, code)
  const { open: previewOpen, setOpen: setPreviewing } = useNativeChatDisclosure(
    blockKey && `code-preview:${blockKey}`,
    false
  )
  const previewAvailable = !growing || fenceClosed
  const previewing = htmlDocument && previewAvailable && previewOpen
  // Find counts the page's source, so a match in it shows the source under the preview.
  const foundUnderPreview = useNativeChatFindInDrawnSource(previewing ? code : null)
  const sourceHidden = previewing && !foundUnderPreview
  const content = useRef<HTMLPreElement | null>(null)
  const highlights = Boolean(language && code && !plain)
  const colored = useSeenOnScreen(content, highlights && deferHighlight && !sourceHidden)
  const setup = useNativeChatHostSetupView()
  const host = setup?.host
  const worktreeId = setup?.codeBlockWorktreeId
  const canRun = runnable && host && worktreeId
  const script = useMemo(
    () => (canRun ? codeBlockTerminalScript(code, language) : null),
    [canRun, code, language]
  )
  const fallbackKey = useId()
  // A fork keeps its source's message ids, so the transcript's own scope keeps the two runs apart.
  const runScope = useContext(NativeChatDisclosureContext)?.runScope
  const runKey =
    blockKey && runScope ? `code-run:${runScope}:${blockKey}` : `code-run:${fallbackKey}`
  const runState = useNativeChatCodeBlockRun(runKey)
  const runTerminal = runState?.status === 'running' ? runState.terminal : undefined
  // A paired host's PTY streams through its mirror id; this app's own by the id it reported.
  const runPtyId =
    host && runTerminal
      ? host.kind === 'environment'
        ? toRemoteRuntimePtyId(runTerminal.handle, host.environmentId)
        : runTerminal.ptyId
      : null
  const { open: runHidden, setOpen: setRunHidden } = useNativeChatDisclosure(
    blockKey && `code-run-hidden:${blockKey}`,
    false
  )
  // Play runs what is shown, so a runnable block always wraps: none of it scrolls out of view.
  const offersRun = Boolean(host && worktreeId && script)
  const wrapsLines = wrapped || offersRun
  const actions = code ? (
    <>
      {host && worktreeId && script ? (
        <NativeChatCodeRunButton
          running={runState?.status === 'running'}
          onRun={() => startNativeChatCodeBlockRun(runKey, host, worktreeId, script)}
        />
      ) : null}
      {offersRun ? null : (
        <NativeChatCodeWrapButton wrapped={wrapped} onToggle={() => setWrapped(!wrapped)} />
      )}
      <NativeChatCopyButton
        platformLineEndings
        text={withoutRenderedCodeNewline(code)}
        label={t('components.native-chat.copyCode', 'Copy code')}
      />
    </>
  ) : null

  return (
    <div
      dir="ltr"
      data-native-chat-code-block={code ? '' : undefined}
      className="group/code relative my-3 min-w-0 max-w-full overflow-hidden rounded-lg border border-chat-code-border bg-chat-code-surface"
    >
      {language ? (
        <div
          className={cn(
            // Not the message's words, so a copied or quoted selection leaves them out.
            'flex select-none items-center justify-between gap-2 px-3',
            htmlDocument ? 'h-8.5' : 'h-7.5'
          )}
        >
          {htmlDocument ? (
            <NativeChatHtmlViewToggle
              previewing={previewing}
              previewAvailable={previewAvailable}
              onChange={setPreviewing}
            />
          ) : (
            <span
              data-code-language={language}
              // Chrome, not the message's words: Find counts what the message says.
              data-native-chat-find-skip
              className="min-w-0 truncate font-sans text-xs text-chat-foreground-faint"
            >
              {getCodeFenceLanguageLabel(language)}
            </span>
          )}
          {code ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
        </div>
      ) : null}
      {previewing ? <NativeChatHtmlPreview code={code} /> : null}
      <pre
        ref={content}
        data-native-chat-code-content
        hidden={sourceHidden}
        className={cn(
          'scrollbar-sleek m-0 max-w-full font-mono text-chat-code leading-[1.625] text-chat-code-foreground',
          // Long inline code stalls Chromium layout. min-content preserves the padding after wide lines.
          code.length >= 10_000 &&
            React.isValidElement(children) &&
            '[&>code]:block [&>code]:min-w-min',
          wrapsLines ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'overflow-x-auto',
          // Margin, not padding: overflowing text scrolls under padding, so only a margin keeps it out from under the actions.
          htmlDocument
            ? cn(
                'px-3 pb-3',
                foundUnderPreview ? 'border-t border-chat-code-border pt-3' : 'pt-0.5'
              )
            : language
              ? 'px-3 pt-0.5 pb-3'
              : 'mr-17 p-3 pr-1.5'
        )}
      >
        {highlights && language ? (
          <code>
            {colored && !sourceHidden ? (
              <NativeChatHighlightedCode
                code={code}
                language={language}
                streaming={growing && !fenceClosed}
              />
            ) : (
              code
            )}
          </code>
        ) : (
          children
        )}
      </pre>
      {runState ? (
        <NativeChatCodeBlockRunOutput
          state={runState}
          hidden={runHidden}
          onToggleHidden={() => setRunHidden(!runHidden)}
          ptyId={runPtyId}
        />
      ) : null}
      {code && !language ? (
        <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5 opacity-100 transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover/code:pointer-events-auto group-hover/code:opacity-100 [[class~='group/code']:has(:focus-visible)_&]:pointer-events-auto [[class~='group/code']:has(:focus-visible)_&]:opacity-100">
          {actions}
        </div>
      ) : null}
    </div>
  )
}

/** Tokens are a DOM node each: a deferred block off screen (or cut by a clamp) stays plain until
 *  first seen, then stays colored. */
function useSeenOnScreen(node: React.RefObject<HTMLElement | null>, waits: boolean): boolean {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const element = node.current
    if (!waits || seen || !element) {
      return
    }
    return observeTranscriptVisibility(element, (visible) => {
      if (visible) {
        setSeen(true)
      }
    })
  }, [node, waits, seen])
  return seen || !waits
}

function NativeChatCodeWrapButton({
  wrapped,
  onToggle
}: {
  wrapped: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = wrapped
    ? t('components.native-chat.disableLineWrap', 'Disable line wrap')
    : t('components.native-chat.wrapLines', 'Wrap lines')
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={label}
      aria-pressed={wrapped}
      title={label}
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-accent-foreground"
    >
      <WrapText className="size-3.5" />
    </button>
  )
}

/** For an item's text: unvirtualized and clamped, so only blocks on screen pay for their tokens. */
export function NativeChatDeferredCodeBlock(props: {
  children?: React.ReactNode
  language?: string
  sourceLine?: number
}): React.JSX.Element {
  return <NativeChatCodeBlock {...props} deferHighlight />
}

function NativeChatCodeRunButton({
  running,
  onRun
}: {
  running: boolean
  onRun: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.runInTerminal', 'Run')
  return (
    <button
      type="button"
      onClick={onRun}
      disabled={running}
      aria-label={label}
      title={label}
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    >
      <Play className="size-3.5" />
    </button>
  )
}

/** An agent reply's code block, which can run in the chat's workspace. */
export function NativeChatRunnableCodeBlock(props: {
  children?: React.ReactNode
  language?: string
  sourceLine?: number
}): React.JSX.Element {
  return <NativeChatCodeBlock {...props} runnable />
}

/** For dimmed rows: their code keeps the row's faint color, so it is not tokenized at all. */
export function NativeChatPlainCodeBlock(props: {
  children?: React.ReactNode
  language?: string
  sourceLine?: number
}): React.JSX.Element {
  return <NativeChatCodeBlock {...props} plain />
}

function extractCodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(extractCodeText).join('')
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractCodeText(node.props.children)
  }
  return ''
}
