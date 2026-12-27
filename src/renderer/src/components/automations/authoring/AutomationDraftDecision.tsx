import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { describeAutomationSchedule } from '../../../../../shared/automations/scheduling/automation-schedules'
import { formatUiAutomationScheduleDescriptor } from '../details/automation-schedule-label'
import { buildDraftSchedule, parseDraftTime } from './automation-draft-model'
import type { AutomationDraft } from './AutomationEditorDialog'
import type { AutomationTemplate } from './automation-templates'

export type DraftDecision = 'discard' | AutomationTemplate

export function AutomationDraftDecision({
  draft,
  decision,
  trigger,
  onCancel,
  onConfirm
}: {
  draft: AutomationDraft
  decision: DraftDecision
  trigger: HTMLElement | null
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const template = decision === 'discard' ? null : decision
  const keepEditing = t('components.native-chat.notes.keepEditing', 'Keep editing')
  const schedule =
    template &&
    buildDraftSchedule({ ...draft, ...template }, parseDraftTime(template.time ?? draft.time))

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel()
        }
      }}
    >
      <DialogContent
        size="confirm"
        scrollable
        initialFocus="cancel"
        onCloseAutoFocus={(event) => {
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {template
              ? t('automations.editor.replaceTitle', 'Replace this draft?')
              : t('automations.editor.discardTitle', 'Discard unsaved changes?')}
          </DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {template
              ? t(
                  'automations.editor.replaceDetails',
                  'This replaces the automation’s name, prompt, schedule and grace period.'
                )
              : draft.name.trim()
                ? t('automations.editor.discardNamed', 'Changes to “{{name}}” will be lost.', {
                    name: draft.name.trim()
                  })
                : t(
                    'automations.editor.discardDetails',
                    'Closing the editor will delete this draft.'
                  )}
          </DialogDescription>
        </DialogHeader>
        {template && schedule && (
          <div className="grid gap-1 rounded-md border border-border/70 bg-muted/30 p-3 [overflow-wrap:anywhere]">
            <p className="text-sm font-medium">{template.name}</p>
            <p className="text-xs text-muted-foreground">
              {formatUiAutomationScheduleDescriptor(
                describeAutomationSchedule(schedule.rrule),
                t,
                intlLocale
              )}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed">{template.prompt}</p>
          </div>
        )}
        <DialogFooter>
          {template ? (
            <>
              <DialogCancel>{keepEditing}</DialogCancel>
              <Button size="sm" onClick={onConfirm}>
                {t(
                  'auto.components.automations.AutomationEditorDialogHeader.31f9253920',
                  'Use template'
                )}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={onConfirm}>
                {t('components.native-chat.notes.discard', 'Discard')}
              </Button>
              <DialogCancel variant="default">{keepEditing}</DialogCancel>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
