import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { notionDisconnect } from '@/runtime/notion/runtime-notion-client'
import { useTranslate } from '@/i18n/use-translate'
import { NotionConnectForm } from '../notion/NotionConnectForm'
import { NotionMappingEditor } from '../notion/NotionMappingEditor'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { getConnectStepState, type ConnectStepProps } from './task-source-setup-state'

export function NotionSetupSteps({
  visible,
  canHide,
  onToggleVisible,
  connected,
  checking,
  target
}: ConnectStepProps & { target: RuntimeClientTarget }): React.JSX.Element {
  const t = useTranslate()
  const [error, setError] = useState<string | null>(null)

  return (
    <ol className="divide-y divide-border/50">
      <TaskSourceStepRow
        index={1}
        state={getConnectStepState({ visible, canHide, onToggleVisible, connected, checking })}
        title={t('auto.components.settings.TaskSourceNotionSetup.connectTitle', 'Connect Notion')}
        description={
          connected
            ? t('components.NotionSetupSteps.connected', 'Connected.')
            : t(
                'components.NotionSetupSteps.connectHint',
                'Paste the token of a Notion internal integration.'
              )
        }
      >
        {connected ? (
          <div className="space-y-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setError(null)
                void notionDisconnect(target).catch((caught) => setError(String(caught)))
              }}
            >
              {t('components.NotionSetupSteps.disconnect', 'Disconnect')}
            </Button>
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        ) : checking ? null : (
          <NotionConnectForm target={target} />
        )}
      </TaskSourceStepRow>
      <TaskSourceStepRow
        index={2}
        state="pending"
        title={t('components.NotionSetupSteps.mappingTitle', 'Choose a task database')}
        description={t(
          'components.NotionSetupSteps.mappingDescription',
          'Default for every project. Override it in project settings.'
        )}
      >
        {connected ? (
          <NotionMappingEditor
            target={target}
            repoId={null}
            emptyLabel={t('components.NotionSetupSteps.noDatabase', 'No database')}
          />
        ) : null}
      </TaskSourceStepRow>
      <TaskSourceShowInTasksStep
        index={3}
        providerLabel={t('auto.components.settings.TasksPane.notion', 'Notion')}
        visible={visible}
        canHide={canHide}
        onToggleVisible={onToggleVisible}
      />
    </ol>
  )
}
