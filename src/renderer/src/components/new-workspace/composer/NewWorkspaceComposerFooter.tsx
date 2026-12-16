import React, { useEffect, useId } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SwitchIndicator } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { ButtonKeyHint } from '@/components/ui/ButtonKeyHint'
import { trackCreateMore } from '@/lib/workspace/creation/create-more-telemetry'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

type NewWorkspaceComposerFooterProps = Pick<
  NewWorkspaceComposerCardProps,
  | 'existingPr'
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
  existingPr,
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
  showCreateMultiple = showCreateMultiple && !existingPr?.opening
  const t = useTranslate()
  const disabledReasonId = useId()
  useEffect(() => {
    if (showCreateMultiple) {
      trackCreateMore('shown')
    }
  }, [showCreateMultiple])
  return (
    <>
      {createDisabledReason ? (
        <p id={disabledReasonId} className="text-xs text-muted-foreground">
          {createDisabledReason}
        </p>
      ) : null}
      {createError ? (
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
      ) : null}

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
            onClick={() => {
              if (!createMultiple) {
                trackCreateMore('enabled')
              }
              onCreateMultipleChange?.(!createMultiple)
            }}
            className="group flex w-fit cursor-pointer items-center gap-2 rounded-md text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <SwitchIndicator checked={createMultiple} />
            <span className="text-muted-foreground transition-colors group-hover:text-foreground">
              {t('auto.components.NewWorkspaceComposerCard.createMultiple', 'Create more')}
            </span>
          </button>
        ) : null}
        <Button
          data-existing-pr-open={existingPr?.opening ? 'true' : undefined}
          onClick={() => void onCreate()}
          disabled={createDisabled}
          size="sm"
          className="text-xs"
          // Why: the title already says what is created; the button keeps the full name for AT.
          aria-label={primaryActionLabel}
          aria-describedby={createDisabledReason ? disabledReasonId : undefined}
        >
          {creating ? <LoaderCircle className="size-4 animate-spin" /> : null}
          {existingPr?.opening
            ? t('workspace.existingPr.open', 'Open workspace')
            : t('auto.components.NewWorkspaceComposerFooter.create', 'Create')}
          <ButtonKeyHint modifierLabel={submitShortcutModifierLabel} />
        </Button>
      </div>
    </>
  )
}
