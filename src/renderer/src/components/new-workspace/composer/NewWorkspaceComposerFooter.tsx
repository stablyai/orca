import React, { useId } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { SwitchIndicator } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useTranslate } from '@/i18n/use-translate'
import { ButtonKeyHint } from '@/components/ui/ButtonKeyHint'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

type NewWorkspaceComposerFooterProps = Pick<
  NewWorkspaceComposerCardProps,
  | 'createError'
  | 'showCreateMultiple'
  | 'createMultiple'
  | 'onCreateMultipleChange'
  | 'onCreate'
  | 'createDisabled'
  | 'creating'
  | 'primaryActionLabel'
> & {
  submitShortcutModifierLabel: string
  createDisabledReason?: string
}

export function NewWorkspaceComposerFooter({
  createError,
  showCreateMultiple = false,
  createMultiple = false,
  onCreateMultipleChange,
  onCreate,
  createDisabled,
  creating,
  primaryActionLabel,
  submitShortcutModifierLabel,
  createDisabledReason
}: NewWorkspaceComposerFooterProps): React.JSX.Element {
  const t = useTranslate()
  const disabledReasonId = useId()
  return (
    <>
      <Collapse open={Boolean(createDisabledReason)} className="mb-0">
        {createDisabledReason ? (
          <p id={disabledReasonId} className="pb-1 text-xs text-muted-foreground">
            {createDisabledReason}
          </p>
        ) : null}
      </Collapse>
      <Collapse open={Boolean(createError)} className="mb-0">
        {createError ? (
          <div className="pb-1">
            <div
              role="alert"
              className="wrap-anywhere rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {createError.help ? (
                <div className="space-y-1">
                  <p className="font-medium">{createError.title}</p>
                  <p>{createError.message}</p>
                  <p className="text-destructive/85">{createError.help}</p>
                </div>
              ) : (
                createError.message
              )}
            </div>
          </div>
        ) : null}
      </Collapse>

      <div
        className={cn(
          'flex items-center gap-3',
          showCreateMultiple ? 'justify-between' : 'justify-end'
        )}
      >
        {showCreateMultiple ? (
          <button
            type="button"
            role="switch"
            aria-checked={createMultiple}
            {...keepFocusPressProps}
            onClick={() => onCreateMultipleChange?.(!createMultiple)}
            className="group flex w-fit cursor-pointer items-center gap-2 rounded-md text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <SwitchIndicator checked={createMultiple} />
            <span className="text-muted-foreground transition-colors group-hover:text-foreground">
              {t('auto.components.NewWorkspaceComposerCard.createMultiple', 'Create more')}
            </span>
          </button>
        ) : null}
        <Button
          onClick={() => void onCreate()}
          disabled={createDisabled}
          size="sm"
          className="text-xs"
          // Why: the title already says what is created; the button keeps the full name for AT.
          aria-label={primaryActionLabel}
          aria-describedby={createDisabledReason ? disabledReasonId : undefined}
        >
          <span className="inline-grid items-center justify-items-center">
            <span
              className={cn(
                'col-start-1 row-start-1 inline-flex items-center gap-1.5 transition-opacity motion-reduce:transition-none',
                creating && 'invisible opacity-0'
              )}
            >
              {t('auto.components.NewWorkspaceComposerFooter.create', 'Create')}
              <ButtonKeyHint modifierLabel={submitShortcutModifierLabel} />
            </span>
            <span
              aria-hidden={!creating}
              className={cn(
                'col-start-1 row-start-1 inline-flex items-center justify-center transition-opacity motion-reduce:transition-none',
                creating ? 'opacity-100' : 'invisible opacity-0'
              )}
            >
              {/* A hidden spinner that turns still redraws the page on every frame. */}
              <LoaderCircle className={cn('size-4', creating && 'animate-spin')} />
            </span>
          </span>
        </Button>
      </div>
    </>
  )
}
