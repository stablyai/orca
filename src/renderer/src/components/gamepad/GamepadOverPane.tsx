import { Check, MessageCircleQuestion } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { GamepadGlyph } from './GamepadGlyph'
import { ESCAPE_HOLD_MS } from './gamepad-overlay'

export type PaneBox = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>

/** A point in the middle of the pane, kept far enough from the window's edges for the wheel. */
export function OverPane({
  box,
  children
}: {
  box: PaneBox
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="pointer-events-none fixed z-50"
      style={{
        left: `clamp(18.5rem, ${box.left + box.width / 2}px, 100vw - 18.5rem)`,
        top: `clamp(11rem, ${box.top + box.height / 2}px, 100vh - 11rem)`
      }}
      role="status"
    >
      {children}
    </div>
  )
}

const PILL =
  'flex items-center gap-2 rounded-full border border-border bg-popover px-4 py-2 text-sm whitespace-nowrap text-popover-foreground shadow-floating transition duration-150 starting:opacity-0'

/** Fills a ring for as long as B still has to be held. */
export function GamepadHoldHint({ box }: { box: PaneBox }): React.JSX.Element {
  const t = useTranslate()
  return (
    <OverPane box={box}>
      <p className={`${PILL} absolute -translate-1/2`}>
        <span className="relative -my-1 -ml-1 flex size-7 items-center justify-center">
          <svg
            viewBox="-14 -14 28 28"
            className="absolute inset-0 -rotate-90 fill-none"
            aria-hidden
          >
            <circle r="12.5" strokeWidth="3" className="stroke-muted" />
            <circle
              r="12.5"
              strokeWidth="3"
              strokeLinecap="round"
              pathLength="1"
              strokeDasharray="1"
              className="stroke-primary transition-[stroke-dashoffset] ease-linear [stroke-dashoffset:0] starting:[stroke-dashoffset:1]"
              style={{ transitionDuration: `${ESCAPE_HOLD_MS}ms` }}
            />
          </svg>
          <span className="text-xs font-medium">B</span>
        </span>
        {t('gamepad.holdEscape', 'Keep holding to send Esc')}
      </p>
    </OverPane>
  )
}

/** Shown in place of the wheel while there is nothing to put on it. */
export function GamepadEmptyWheel({ box }: { box: PaneBox }): React.JSX.Element {
  const t = useTranslate()
  return (
    <OverPane box={box}>
      <div className="absolute flex w-72 -translate-1/2 flex-col items-center gap-1 rounded-xl border border-border bg-popover p-5 text-center text-sm text-popover-foreground shadow-floating transition-opacity duration-150 starting:opacity-0">
        <p className="font-medium">{t('gamepad.empty.title', 'No Quick Commands yet')}</p>
        <p className="text-xs text-balance text-muted-foreground">
          {t('gamepad.empty.description', 'Save the prompts you send often, then pick one here.')}
        </p>
        <p className="flex items-center gap-1.5 pt-2">
          <GamepadGlyph name="A" primary />
          {t('gamepad.empty.add', 'Add one')}
          <span className="w-2" />
          <GamepadGlyph name="B" />
          {t('gamepad.action.close', 'Close')}
        </p>
      </div>
    </OverPane>
  )
}

export type Notice = {
  tone?: 'asks' | 'done'
  /** What it is about: a workspace or a command. */
  subject?: string
  text?: string
  /** Y leads there. */
  opens?: boolean
}

export function GamepadNotice({ tone, subject, text, opens }: Notice): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-14 z-50 flex justify-center"
      role="status"
    >
      <p className={`${PILL} starting:translate-y-2 motion-reduce:starting:translate-y-0`}>
        {tone === 'asks' ? (
          <MessageCircleQuestion className="size-4 shrink-0 text-status-warning" aria-hidden />
        ) : null}
        {tone === 'done' ? (
          <Check className="size-4 shrink-0 text-status-success" aria-hidden />
        ) : null}
        <span>
          {subject ? <span className="font-medium">{subject}</span> : null}
          {subject && text ? ' ' : null}
          {text}
        </span>
        {opens ? (
          <span className="ml-1 flex items-center gap-1.5 border-l border-border pl-3 text-muted-foreground">
            <GamepadGlyph name="Y" />
            {t('gamepad.call.open', 'Open')}
          </span>
        ) : null}
      </p>
    </div>
  )
}
