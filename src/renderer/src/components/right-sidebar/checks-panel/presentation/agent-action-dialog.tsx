import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  SourceControlAgentActionDialog,
  type SourceControlAgentActionDialogProps
} from '../../source-control/ai/SourceControlAgentActionDialog'
import type { ChecksAgentComposerState } from '../panel/panel-state-types'

/** The agent dialog behind the panel's Fix and Resolve actions; it stays mounted while no action is open. */
export function ChecksPanelAgentActionDialog({
  open,
  action,
  onClose,
  worktreeId,
  connectionId,
  repoId,
  launchPlatform,
  onSaveAgentDefault
}: {
  action: ChecksAgentComposerState | null
  onClose: () => void
  worktreeId: string | null
} & Pick<
  SourceControlAgentActionDialogProps,
  'open' | 'connectionId' | 'repoId' | 'launchPlatform' | 'onSaveAgentDefault'
>): React.JSX.Element {
  const t = useTranslate()
  return (
    <SourceControlAgentActionDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose()
        }
      }}
      actionId={action?.actionId ?? 'fixChecks'}
      title={
        action?.title ?? t('auto.components.right.sidebar.ChecksPanel.7fad8509fe', 'Fix With AI')
      }
      description={action?.description ?? ''}
      baseCommandInput={action?.prompt ?? ''}
      worktreeId={worktreeId}
      groupId={worktreeId}
      connectionId={connectionId}
      repoId={repoId}
      promptDelivery="submit-after-ready"
      launchPlatform={launchPlatform}
      launchSource={action?.launchSource ?? 'task_page'}
      onSaveAgentDefault={onSaveAgentDefault}
      {...action?.launchContext}
    />
  )
}
