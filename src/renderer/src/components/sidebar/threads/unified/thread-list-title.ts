import type { Translate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { showsThreadListOnly } from '../../../../../../shared/settings/unified-sidebar-view'

/** The thread list calls an unnamed thread a chat, as its New button does; saved titles keep the shared name. */
export function threadListTitle(title: string, t: Translate): string {
  return title.trim() === t('threads.untitled', 'New thread')
    ? t('threads.newChat', 'New chat')
    : title.trim()
}

/** For dialogs and toasts, which either sidebar view can open. */
export function shownThreadTitle(title: string, t: Translate): string {
  return !isSecondaryAppWindow() && showsThreadListOnly(useAppStore.getState().settings)
    ? threadListTitle(title, t)
    : title
}
