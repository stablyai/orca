import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, LoaderCircle, TextCursorInput } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { conversationRoleLabel } from './ai-vault-session-row-display'
import { translate } from '@/i18n/i18n'
import { beginAsyncClipboardCopy, currentClipboardCopy } from '@/lib/clipboard/clipboard-copy-order'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AiVaultSessionPromptPreview } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-display'

// Main-process reparsing has no deadline; cap loading for huge or stalled transcripts.
const FULL_FIRST_PROMPT_LOAD_TIMEOUT_MS = 15_000

function canLoadFullFirstPrompt(
  session: Pick<AiVaultSession, 'executionHostId' | 'filePath'>
): boolean {
  return (
    session.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    Boolean(session.filePath.trim()) &&
    typeof window.api.aiVault.getFirstUserPrompt === 'function'
  )
}

export function FirstPromptCard({
  session,
  preview,
  copyHidden = false
}: {
  session: AiVaultSession
  /** Short list-scan text, replaced by the full opening ask when available. */
  preview: AiVaultSessionPromptPreview | null
  copyHidden?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // Initialize loading here to avoid synchronous effect state updates (react-doctor: no-adjust-state-on-prop-change).
  const [fullText, setFullText] = useState<string | null>(null)
  const [loading, setLoading] = useState(() => canLoadFullFirstPrompt(session))
  const [copies, setCopies] = useState(0)
  const copied = copies > 0
  const [copying, setCopying] = useState(false)
  const fullTextRef = useRef<string | null>(null)
  const loadPromiseRef = useRef<Promise<string | null> | null>(null)
  // Bumped on unmount/cleanup so a late response cannot write into a dead card.
  const generationRef = useRef(0)
  const mountedRef = useRef(false)

  const { agent, codexHome, executionHostId, filePath, sessionId } = session

  const loadFullPrompt = useCallback((): Promise<string | null> => {
    if (fullTextRef.current != null) {
      return Promise.resolve(fullTextRef.current)
    }
    if (loadPromiseRef.current) {
      return loadPromiseRef.current
    }

    if (!canLoadFullFirstPrompt({ executionHostId, filePath })) {
      // Deps can change to a non-loadable session after mount started `loading`.
      setLoading(false)
      return Promise.resolve(null)
    }
    const getFirstUserPrompt = window.api.aiVault.getFirstUserPrompt

    const generation = generationRef.current
    const isStale = (): boolean => generationRef.current !== generation
    let timeoutId: number | undefined
    const deadline = new Promise<null>((resolve) => {
      timeoutId = window.setTimeout(() => {
        resolve(null)
      }, FULL_FIRST_PROMPT_LOAD_TIMEOUT_MS)
    })

    const promise = Promise.race([
      getFirstUserPrompt({
        agent,
        filePath,
        sessionId,
        executionHostId,
        codexHome
      }),
      deadline
    ])
      .then((result) => {
        if (isStale()) {
          return null
        }
        // A timed-out read lands here as null and falls back to the preview text.
        const prompt = result?.prompt?.trim() || null
        fullTextRef.current = prompt
        setFullText(prompt)
        return prompt
      })
      .catch(() => {
        if (isStale()) {
          return null
        }
        fullTextRef.current = null
        setFullText(null)
        return null
      })
      .finally(() => {
        window.clearTimeout(timeoutId)
        // A stale settle must not clear the live request's dedupe handle.
        if (isStale()) {
          return
        }
        setLoading(false)
        // Left null on timeout/failure so a later copy click can retry.
        loadPromiseRef.current = null
      })

    loadPromiseRef.current = promise
    return promise
  }, [agent, codexHome, executionHostId, filePath, sessionId])

  // List payloads omit full prompts; load on mount, with session.id keys resetting state on switches.
  useEffect(() => {
    mountedRef.current = true
    void loadFullPrompt()
    return () => {
      mountedRef.current = false
      generationRef.current += 1
      // Drop the stale dedupe handle so StrictMode remounts/prop changes start a request that can clear loading.
      loadPromiseRef.current = null
    }
  }, [loadFullPrompt])

  useEffect(() => {
    if (!copies) {
      return
    }
    const timer = window.setTimeout(() => setCopies(0), 1400)
    return () => window.clearTimeout(timer)
  }, [copies])

  const previewText = preview?.text ?? ''
  const displayText = (fullText ?? previewText).trim()
  const displaySource = fullText ? 'first-user-prompt' : preview?.source
  const showEmpty = !loading && !displayText

  const copyFirstPrompt = (): void => {
    const generation = generationRef.current
    const isCurrent = beginAsyncClipboardCopy()
    setCopying(true)
    // Wait for the full body before falling back to the 220-character list preview.
    void loadFullPrompt()
      .then((loaded) => {
        const copyText = (loaded ?? previewText).trim()
        if (!isCurrent() || generationRef.current !== generation || !copyText) {
          return
        }
        const write = window.api.ui.writeClipboardText(copyText)
        const isCurrentWrite = currentClipboardCopy()
        return write.then(() => {
          if (isCurrentWrite() && generationRef.current === generation) {
            setCopies((count) => count + 1)
          }
        })
      })
      .catch(() => {
        // Clipboard / load failures leave the button idle so the user can retry.
      })
      .finally(() => {
        if (mountedRef.current) {
          setCopying(false)
        }
      })
  }

  return (
    <section className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        <span className="text-muted-foreground opacity-80 forced-colors:opacity-100">
          <TextCursorInput className="size-3" />
        </span>
        <span>{promptSectionLabel(displaySource, t)}</span>
      </div>
      <div className="rounded-md border border-border/70 bg-foreground/[0.04] px-2.5 py-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            <span>{conversationRoleLabel('user', t, session)}</span>
            {loading || copying ? (
              <LoaderCircle className="size-3 shrink-0 animate-spin text-muted-foreground/70" />
            ) : null}
          </div>
          {copyHidden ? null : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              draggable={false}
              disabled={copying || (!displayText && !loading)}
              onClick={(event) => {
                event.stopPropagation()
                copyFirstPrompt()
              }}
              className="h-6 shrink-0 gap-1 px-1.5 text-[10px] text-muted-foreground"
              aria-label={copyPromptLabel(displaySource, t)}
            >
              {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
              {copied
                ? t('auto.components.right.sidebar.AiVaultSessionDetails.copied', 'Copied')
                : t('auto.components.right.sidebar.AiVaultSessionDetails.copy', 'Copy')}
            </Button>
          )}
          <span role="status" className="sr-only">
            {copied && promptCopiedLabel(displaySource)}
          </span>
        </div>
        {showEmpty ? (
          <p className="text-[11px] leading-4 text-muted-foreground">
            {t(
              'auto.components.right.sidebar.AiVaultSessionDetails.noFirstPromptAvailable',
              'No first prompt available'
            )}
          </p>
        ) : (
          <p
            dir="auto"
            className="scrollbar-sleek max-h-48 select-text overflow-y-auto whitespace-pre-wrap text-start text-[12px] leading-[1.35] text-foreground/90 [overflow-wrap:anywhere] [unicode-bidi:plaintext]"
          >
            {displayText ||
              t(
                'auto.components.right.sidebar.AiVaultSessionDetails.loadingFirstPrompt',
                'Loading first prompt…'
              )}
          </p>
        )}
      </div>
    </section>
  )
}

function promptSectionLabel(
  source: AiVaultSessionPromptPreview['source'] | undefined,
  t: Translate = translate
): string {
  if (source === 'first-user-prompt') {
    return t('auto.components.right.sidebar.AiVaultSessionDetails.firstPrompt', 'First prompt')
  }
  if (source === 'preview-window') {
    return t('auto.components.right.sidebar.AiVaultSessionDetails.recentPrompt', 'Recent prompt')
  }
  return t('auto.components.right.sidebar.AiVaultSessionDetails.prompt', 'Prompt')
}

function copyPromptLabel(
  source: AiVaultSessionPromptPreview['source'] | undefined,
  t: Translate = translate
): string {
  if (source === 'first-user-prompt') {
    return t(
      'auto.components.right.sidebar.AiVaultSessionDetails.copyFirstPrompt',
      'Copy first prompt'
    )
  }
  if (source === 'preview-window') {
    return t(
      'auto.components.right.sidebar.AiVaultSessionDetails.copyRecentPrompt',
      'Copy recent prompt'
    )
  }
  return t('auto.components.right.sidebar.AiVaultSessionDetails.copyPrompt', 'Copy prompt')
}

function promptCopiedLabel(source: AiVaultSessionPromptPreview['source'] | undefined): string {
  return source === 'first-user-prompt'
    ? translate(
        'auto.components.right.sidebar.AiVaultSessionDetails.firstPromptCopied',
        'First prompt copied'
      )
    : translate(
        'auto.components.right.sidebar.AiVaultSessionDetails.recentPromptCopied',
        'Recent prompt copied'
      )
}
