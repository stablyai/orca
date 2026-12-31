import { useTranslate } from '@/i18n/use-translate'

/** Names the list for what it shows, however it is grouped. */
export function useSidebarListTitle(threadListOnly: boolean): string {
  const t = useTranslate()
  return threadListOnly
    ? t('threads.title', 'Threads')
    : t('dashboard.sidebar.workspaces', 'Workspaces')
}
