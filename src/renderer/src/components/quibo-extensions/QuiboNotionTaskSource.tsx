import type { ComponentProps } from 'react'
import { NotionIcon } from '@/components/icons/NotionIcon'
import { translate } from '@/i18n/i18n'
import { NotionSetupSteps } from '../settings/tasks/TaskSourceNotionSetup'
import type { TaskProviderReadiness } from '../settings/tasks/task-source-setup-state'

export const NOTION_TASK_PROVIDER_META = {
  get label() {
    return translate('auto.components.settings.TasksPane.notion', 'Notion')
  },
  get description() {
    return translate(
      'auto.components.settings.TasksPane.notionDescription',
      'Show Notion in Tasks.'
    )
  },
  Icon: ({ className }: { className?: string }) => <NotionIcon className={className} />
}

export function QuiboNotionTaskSetup({
  readiness,
  onToggleProvider,
  ...setup
}: Pick<ComponentProps<typeof NotionSetupSteps>, 'target' | 'canHide'> & {
  readiness: TaskProviderReadiness
  onToggleProvider: (provider: 'notion') => void
}): React.JSX.Element {
  return (
    <NotionSetupSteps
      {...setup}
      connected={readiness.connected}
      checking={readiness.checking}
      visible={readiness.visible}
      onToggleVisible={() => onToggleProvider('notion')}
    />
  )
}
