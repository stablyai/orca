import { SidebarLoadingStatus } from '@/components/sidebar/SidebarLoadingStatus'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function StartupWorktreeRefreshStatus(): React.JSX.Element | null {
  const completed = useAppStoreKey('startupWorktreeRefreshCompleted')
  return completed ? null : <SidebarLoadingStatus section="workspaces" />
}
