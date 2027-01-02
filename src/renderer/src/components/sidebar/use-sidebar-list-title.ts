import { useTranslate, type Translate } from '@/i18n/use-translate'

/** Names the list for what it shows, however it is grouped. */
export function sidebarListTitle(threadListOnly: boolean, t: Translate): string {
  return threadListOnly
    ? t('threads.title', 'Threads')
    : t('dashboard.sidebar.workspaces', 'Workspaces')
}

export function useSidebarListTitle(threadListOnly: boolean): string {
  return sidebarListTitle(threadListOnly, useTranslate())
}
