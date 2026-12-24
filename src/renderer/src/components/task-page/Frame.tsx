import type { TaskPageComposerActionsModel } from './use-task-page-composer-actions'
import { TaskPageListChrome } from './ListChrome'
import { CnbTasks } from './cnb/CnbTasks'
import { TaskPageContent } from './Content'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
export function TaskPageFrame({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  if (model.cnbSource.active && !model.taskPageListChromeHidden) {
    return (
      <RailPage>
        <CnbTasks model={model} />
      </RailPage>
    )
  }
  return (
    <RailPage>
      <TaskPageListChrome model={model} />
      <RailPageBody>
        <TaskPageContent model={model} />
      </RailPageBody>
    </RailPage>
  )
}
