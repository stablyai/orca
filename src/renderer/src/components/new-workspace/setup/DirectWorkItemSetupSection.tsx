// @protected-copy: asks whether to run the project's setup commands.
import { DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { DirectWorkItemSetupRequest } from '@/lib/workspace/creation/work-item/direct-work-item-setup'
import { SetupCommandPreview } from './SetupCommandPreview'
import { WorkspaceSetupChoice } from './WorkspaceSetupChoice'
import { selectWorkspaceSetupCopy } from './workspace-setup-section-model'
import { getDirectWorkspaceSetupLabels } from './direct-work-item-setup-copy'

/** What setup would run, and the Run or Skip choice; while the setup can't be read, a retry. */
export function DirectWorkItemSetupSection({
  inspection,
  checking,
  onRetry,
  onChoose
}: {
  inspection: DirectWorkItemSetupRequest['inspection']
  checking: boolean
  onRetry: () => void
  onChoose: DirectWorkItemSetupRequest['choose']
}): React.JSX.Element {
  const t = useTranslate()
  const unavailable = inspection.kind === 'unavailable'
  const setupConfig = unavailable ? null : inspection.setupConfig
  const copy = selectWorkspaceSetupCopy(setupConfig, getDirectWorkspaceSetupLabels(t))

  return (
    <div className="space-y-2">
      {setupConfig ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-medium text-muted-foreground">{copy.configLabel}</label>
            <span className="rounded border border-border/50 bg-muted/30 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {copy.sourceLabel}
            </span>
          </div>
          <SetupCommandPreview setupConfig={setupConfig} />
        </>
      ) : null}
      {unavailable ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            {t(
              'components.newWorkspace.setupCheckFailed',
              'Could not check setup configuration. Try again.'
            )}
          </p>
          <Button variant="outline" disabled={checking} onClick={onRetry}>
            {t('components.newWorkspace.directSetup.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
      <div className="space-y-2">
        {setupConfig ? (
          <div className="text-[11px] font-medium text-muted-foreground">{copy.askLabel}</div>
        ) : null}
        <WorkspaceSetupChoice
          decision={null}
          onChange={onChoose}
          runLabel={copy.runButtonLabel}
          skipLabel={copy.skipButtonLabel}
          disabled={unavailable}
        />
        <DialogDescription size="compact">{copy.help}</DialogDescription>
      </div>
    </div>
  )
}
