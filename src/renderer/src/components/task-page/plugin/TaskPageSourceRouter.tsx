import React from 'react'
import { LoaderCircle } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PluginTaskSourcePage } from './PluginTaskSourcePage'
import { useTaskPageSourceView } from './use-active-plugin-task-source'

/** Shows a plugin task source's page, or the built-in task page for built-in sources. */
export function TaskPageSourceRouter({
  builtin: BuiltinTaskPage
}: {
  builtin: React.ComponentType
}): React.JSX.Element {
  const view = useTaskPageSourceView()
  const openPluginTaskItem = useAppStoreKey('taskPageData', (data) => data.openPluginTaskItem)
  if (view.kind === 'plugin') {
    return (
      <PluginTaskSourcePage
        // Why openedAt: opening the same item again must remount, so its closed detail reopens.
        key={`${view.source.key}#${openPluginTaskItem?.id ?? ''}#${openPluginTaskItem?.openedAt ?? ''}`}
        source={view.source}
        initialItem={openPluginTaskItem}
      />
    )
  }
  if (view.kind === 'pending') {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center bg-background">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }
  return <BuiltinTaskPage />
}
