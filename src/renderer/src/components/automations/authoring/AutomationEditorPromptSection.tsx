import { useFieldError } from '@/components/ui/field-error'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import React from 'react'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS } from '../automation-page-parts'
import type { AutomationDraft } from './AutomationEditorDialog'
import { AutomationEditorPromptEditor } from './AutomationEditorPromptEditor'

type AutomationEditorPromptSectionProps = {
  nameRef: React.RefObject<HTMLTextAreaElement | null>
  promptRef: React.Ref<{ focus: () => void }>
  invalid: boolean
  draft: AutomationDraft
  onDraftChange: (updater: (current: AutomationDraft) => AutomationDraft) => void
  onUseSavedPrompt?: () => void
  onDismiss: () => void
}

export function AutomationEditorPromptSection({
  nameRef,
  promptRef,
  invalid,
  draft,
  onDraftChange,
  onUseSavedPrompt,
  onDismiss
}: AutomationEditorPromptSectionProps): React.JSX.Element {
  const t = useTranslate()
  const promptError = useFieldError(
    invalid && t('automations.botTarget.promptMissing', 'Enter what it should do.')
  )
  const namePlaceholder = t(
    'auto.components.automations.AutomationEditorDialogHeader.1d9826933e',
    'Weekday repo audit'
  )
  const nameLabel = t(
    'auto.components.automations.AutomationEditorDialogHeader.58f56b73d9',
    'Automation name'
  )
  const editNameLabel = t(
    'auto.components.automations.AutomationEditorPromptSection.a7c3e91b04',
    'Edit name'
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-8 py-6 @max-[35rem]:flex-none">
      {draft.scheduleWarning ? (
        <div className="mb-4 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {draft.scheduleWarning}
        </div>
      ) : null}
      <div className="group/title mb-5 flex max-w-full items-start gap-1">
        <ImeTextarea
          ref={nameRef}
          value={draft.name}
          rows={1}
          placeholder={namePlaceholder}
          aria-label={nameLabel}
          onChange={(event) =>
            onDraftChange((current) => ({ ...current, name: event.target.value }))
          }
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
            }
          }}
          className="max-w-[calc(100%-2rem)] min-w-0 resize-none overflow-hidden border-0 bg-transparent px-0 py-0 text-[28px] font-semibold leading-tight text-foreground shadow-none outline-none ring-0 [field-sizing:content] placeholder:text-muted-foreground"
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={editNameLabel}
              onClick={() => nameRef.current?.focus()}
              className="mt-1 shrink-0 text-muted-foreground can-hover:opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-within/title:opacity-100 focus-visible:opacity-100"
            >
              <Pencil className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {editNameLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className={cn('mb-2', AUTOMATION_EDITOR_SECTION_LABEL_CLASS)}>
        {draft.bot
          ? t('automations.botTarget.prompt', 'What should it do?')
          : t('auto.components.automations.AutomationEditorDialog.058c23cb3f', 'Prompt')}
      </div>
      <AutomationEditorPromptEditor
        promptRef={promptRef}
        {...promptError.props}
        value={draft.prompt}
        placeholder={t(
          'auto.components.automations.AutomationEditorDialog.6d778190b7',
          'Run the weekly dependency audit and summarize risky changes.'
        )}
        ariaLabel={t('auto.components.automations.AutomationEditorDialog.058c23cb3f', 'Prompt')}
        onChange={(prompt) => onDraftChange((current) => ({ ...current, prompt }))}
        onDismiss={onDismiss}
      />
      {promptError.hint}
      {onUseSavedPrompt ? (
        <div
          role="status"
          className="mt-2 flex items-center gap-2 text-xs text-status-warning-text"
        >
          <span className="min-w-0 flex-1">
            {t(
              'automations.botTarget.changedSinceTyped',
              'The saved text has changed since you typed this. Saving replaces it.'
            )}
          </span>
          <Button type="button" variant="outline" size="xs" onClick={onUseSavedPrompt}>
            {t('automations.botTarget.useStoredText', 'Use the saved text')}
          </Button>
        </div>
      ) : null}
      <p className="mt-2 text-xs text-muted-foreground">
        {t(
          'auto.components.automations.AutomationEditorDialog.827b25a81e',
          'Supports skills, file paths, and built-in commands like'
        )}{' '}
        <code className="rounded bg-muted px-1 font-mono text-[11px]">
          {t('auto.components.automations.AutomationEditorDialog.a4ac8fcc62', '/goal')}
        </code>
        .
      </p>
    </div>
  )
}
