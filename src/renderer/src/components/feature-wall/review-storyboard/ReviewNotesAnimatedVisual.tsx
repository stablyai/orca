import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import {
  ClaudeLogo,
  CodexLogo,
  CornerEnterIcon,
  CursorIcon,
  MessageIcon,
  PlusIcon,
  SendIcon
} from '../storyboard-interaction/storyboard-glyphs'
import { ReviewNotesVisualStyles } from './review-animated-visual-notes-styles'
import { ReviewDiffRows } from './review-notes-diff-rows'
import { startReviewNotesAnimation } from './review-notes-animation'
import { useTranslate } from '@/i18n/use-translate'

// The animation owns timed DOM mutations to avoid React overwriting intermediate beats.
export function ReviewNotesAnimatedVisual(props: { reducedMotion: boolean }): JSX.Element {
  const t = useTranslate()
  const { reducedMotion } = props
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const root = reducedMotion ? null : rootRef.current
    return root ? startReviewNotesAnimation(root) : undefined
  }, [reducedMotion])

  return (
    <div ref={rootRef} className="ravs-window" data-page="notes">
      <div className="ravs-difftoolbar">
        <span className="ravs-diff-path">
          {t(
            'auto.components.feature.wall.ReviewNotesAnimatedVisual.1eee3a397e',
            'src/server/migrate.ts (diff)'
          )}
        </span>
        <span className="ravs-ai-chip" data-ai-notes-chip>
          <button type="button" className="ravs-count-btn" tabIndex={-1} aria-hidden>
            <MessageIcon />{' '}
            {t('auto.components.feature.wall.ReviewNotesAnimatedVisual.5cb213f967', 'AI notes')}{' '}
            <span className="ravs-count-num" data-ai-count>
              0
            </span>
          </button>
          <button type="button" className="ravs-send-btn" data-send-btn tabIndex={-1} aria-hidden>
            <SendIcon />
            <span className="ravs-send-glow" />
          </button>
        </span>
      </div>
      <div className="ravs-diffbody" data-diff-body>
        <div className="ravs-diffscroll" data-diffscroll>
          <ReviewDiffRows />
        </div>
        <div className="ravs-term" data-term aria-hidden>
          <div className="ravs-term-body">
            <div className="ravs-term-line ravs-term-muted" data-term-line-start />
            <div className="ravs-term-line" data-term-line-loaded />
            <div className="ravs-term-line" data-term-line-ack-0 />
            <div className="ravs-term-line" data-term-line-ack-1 />
            <div className="ravs-term-line" data-term-line-tail />
          </div>
        </div>
        <button
          className="ravs-add-note-btn"
          data-add-note-btn
          type="button"
          tabIndex={-1}
          aria-hidden
        >
          <PlusIcon />
        </button>
        <div className="ravs-popover" data-note-popover>
          <div className="ravs-pop-label">
            {t('auto.components.feature.wall.ReviewNotesAnimatedVisual.a7a89d8f94', 'Line')}{' '}
            <span data-pop-line>?</span>
          </div>
          <div className="ravs-pop-input" data-pop-input />
          <div className="ravs-pop-footer">
            <button type="button" className="ravs-pop-btn is-cancel" tabIndex={-1} aria-hidden>
              {t('auto.components.feature.wall.ReviewNotesAnimatedVisual.271ea0cbf3', 'Cancel')}
            </button>
            <button type="button" className="ravs-pop-btn is-add" tabIndex={-1} aria-hidden>
              {t('auto.components.feature.wall.ReviewNotesAnimatedVisual.ea4e45b71b', 'Add note')}
              <CornerEnterIcon />
            </button>
          </div>
        </div>
        <div className="ravs-send-menu" data-send-menu>
          <div className="ravs-menu-section">
            {t(
              'auto.components.feature.wall.ReviewNotesAnimatedVisual.294aaff104',
              'Send notes to'
            )}
          </div>
          <div className="ravs-menu-row" data-send-row="claude">
            <ClaudeLogo />
            <span>
              {t(
                'auto.components.feature.wall.ReviewNotesAnimatedVisual.09094f25e2',
                'Claude Code'
              )}
            </span>
          </div>
          <div className="ravs-menu-row" data-send-row="codex">
            <CodexLogo />
            <span>
              {t('auto.components.feature.wall.ReviewNotesAnimatedVisual.5dbd27c4c2', 'Codex')}
            </span>
          </div>
        </div>
      </div>
      <div className="ravs-cursor" data-cursor>
        <CursorIcon />
        <span className="ravs-ripple" />
      </div>
      <ReviewNotesVisualStyles />
    </div>
  )
}
