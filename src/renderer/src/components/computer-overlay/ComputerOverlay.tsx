import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ComputerOverlayAction,
  ComputerOverlayState
} from '#shared/computer/computer-overlay-types'
import type { OverlayHover } from './computer-overlay-hover'

type Props = {
  state: ComputerOverlayState
  onAction: (action: ComputerOverlayAction) => void
  /** One for the page's life: a new one would forget which control the pointer is on. */
  hover: OverlayHover
}

function statusText(state: ComputerOverlayState, t: Translate): string {
  switch (state.phase) {
    case 'done':
      return t('settings.experimental.computerBatch.overlay.status.done', 'Done')
    case 'stopped':
      return t('settings.experimental.computerBatch.overlay.status.stopped', 'Stopped')
    case 'failed':
      return t(
        'settings.experimental.computerBatch.overlay.status.failed',
        'Stopped at a step that failed'
      )
    case 'asking':
      return t(
        'settings.experimental.computerBatch.overlay.status.asking',
        'Waiting for your answer'
      )
    case 'idle':
      return ''
    case 'running':
      if (state.say) {
        return state.say
      }
      return state.app
        ? t(
            'settings.experimental.computerBatch.overlay.status.workingInApp',
            'An agent is working in {{app}}',
            {
              app: state.app
            }
          )
        : t('settings.experimental.computerBatch.overlay.status.working', 'An agent is working')
  }
}

/** A control that takes clicks. It reports the pointer, and its own removal, since a removed element reports no leave. */
function HoverRegion({
  hover,
  control,
  ...props
}: { hover: OverlayHover; control: string } & React.ComponentProps<'div'>): React.JSX.Element {
  useEffect(() => () => hover.leave(control), [hover, control])
  return (
    <div
      {...props}
      onMouseEnter={() => hover.enter(control)}
      onMouseLeave={() => hover.leave(control)}
    />
  )
}

/** Drawn over the display an agent is working on: where it acts, what it is doing, and how to stop it. */
export function ComputerOverlay({ state, onAction, hover }: Props): React.JSX.Element | null {
  const t = useTranslate()
  if (state.phase === 'idle') {
    return null
  }
  const active = state.phase === 'running' || state.phase === 'asking'
  const approval = state.approval
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden text-popover-foreground">
      {state.highlight ? (
        <div
          key={state.targetSeq}
          data-testid="computer-overlay-highlight"
          className="absolute rounded-md border-2 border-ring animate-out fade-out fill-mode-forwards delay-300 duration-300 motion-reduce:animate-none"
          style={{
            left: state.highlight.x - 2,
            top: state.highlight.y - 2,
            width: state.highlight.width + 4,
            height: state.highlight.height + 4
          }}
        />
      ) : null}
      {state.cursor ? (
        <svg
          data-testid="computer-overlay-cursor"
          aria-hidden
          viewBox="2 1.5 20 20"
          className="absolute top-0 left-0 size-6 drop-shadow-sm transition-transform duration-150 ease-out motion-reduce:transition-none"
          style={{ transform: `translate(${state.cursor.x}px, ${state.cursor.y}px)` }}
        >
          <path
            d="M2 1.5 16.5 8 10 10l-2 6.5z"
            className="fill-primary stroke-background"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
      <div className="absolute inset-x-0 bottom-8 flex flex-col items-center gap-2">
        {approval ? (
          <HoverRegion
            hover={hover}
            control="approval"
            role="alertdialog"
            aria-label={t(
              'settings.experimental.computerBatch.overlay.approval.title',
              'Let agents control {{app}} with fast computer use?',
              { app: approval.name }
            )}
            className="pointer-events-auto w-80 space-y-3 rounded-lg border border-(--notice-border) bg-(--notice-surface) p-3 shadow-notice"
          >
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t(
                  'settings.experimental.computerBatch.overlay.approval.title',
                  'Let agents control {{app}} with fast computer use?',
                  { app: approval.name }
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.experimental.computerBatch.overlay.approval.body',
                  'They can click and type in it without asking again. You can remove it in Settings, under Experimental.'
                )}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => onAction({ type: 'approval', id: approval.id, allow: false })}
              >
                {t('settings.experimental.computerBatch.overlay.approval.deny', "Don't allow")}
              </Button>
              <Button
                size="xs"
                onClick={() => onAction({ type: 'approval', id: approval.id, allow: true })}
              >
                {t('settings.experimental.computerBatch.overlay.approval.allow', 'Allow')}
              </Button>
            </div>
          </HoverRegion>
        ) : null}
        <HoverRegion
          hover={hover}
          control="status"
          role="status"
          className="pointer-events-auto flex max-w-[32rem] items-center gap-2 rounded-full border border-(--notice-border) bg-(--notice-surface) py-1 pr-1 pl-3 text-xs shadow-notice"
        >
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              active ? 'bg-primary' : 'bg-muted-foreground'
            )}
          />
          <span className="truncate">{statusText(state, t)}</span>
          {state.phase === 'running' && state.step && state.step.count > 1 ? (
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {state.step.index + 1}/{state.step.count}
            </span>
          ) : null}
          {active ? (
            <Button
              size="pill"
              variant="destructive"
              className="shrink-0"
              onClick={() => onAction({ type: 'stop' })}
            >
              {t('settings.experimental.computerBatch.overlay.stop', 'Stop')}
              {state.stopKey ? (
                <span className="opacity-80">
                  {t('settings.experimental.computerBatch.overlay.stopKey', 'Esc Esc')}
                </span>
              ) : null}
            </Button>
          ) : (
            <span className="pr-2" />
          )}
        </HoverRegion>
      </div>
    </div>
  )
}
