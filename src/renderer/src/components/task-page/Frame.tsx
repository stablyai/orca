import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { TaskPageGroups } from './task-page-groups'
import { TaskPageListChrome } from './ListChrome'
import { TaskPageContent } from './Content'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'

const LarkTasks = lazyWithRetry(() => import('./lark/LarkTasks'), { reloadKey: 'task-page-lark' })

export function TaskPageFrame({ groups }: { groups: TaskPageGroups }): React.JSX.Element | null {
  if (groups.sourceState.taskSource === 'lark') {
    return (
      <RailPage>
        <Suspense fallback={null}>
          <LarkTasks groups={groups} />
        </Suspense>
      </RailPage>
    )
  }
  return (
    <RailPage>
      <TaskPageListChrome groups={groups} />
      <RailPageBody>
        <TaskPageContent groups={groups} />
      </RailPageBody>
    </RailPage>
  )
}
