/** What adding a left-out project on its host, or removing its copy here, tells the user first. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function wslMoveOpenChatsClose(count: number, t: Translate = translate): string {
  return t('wslMove.leftOut.openChats', '{{count}} open chats in this project will be closed.', {
    count,
    defaultValue_one: '{{count}} open chat in this project will be closed.'
  })
}

export function wslMoveOpenTerminalsClose(count: number, t: Translate = translate): string {
  return t(
    'wslMove.leftOut.openTerminals',
    '{{count}} open terminals in this project will be closed.',
    { count, defaultValue_one: '{{count}} open terminal in this project will be closed.' }
  )
}

export function wslMoveRemoveLeavesHistory(distro: string, t: Translate = translate): string {
  return t(
    'wslMove.leftOut.removeLeavesHistory',
    'Nothing changes on the {{distro}} host. This copy’s tabs and terminal history are removed from Orca, and its chats no longer show under a project. Its automations stay listed but stop running. None of this goes to the host.',
    { distro }
  )
}

export function wslMoveAddOnHostConfirm(
  kind: 'repo' | 'folder',
  distro: string,
  t: Translate = translate
): string {
  return kind === 'repo'
    ? t(
        'wslMove.leftOut.addConfirm',
        'This opens the same folder as a new project on the {{distro}} host, and starts {{distro}} if it’s stopped. Its chats, history and automations stay on this computer and don’t come along. The copy here stays until you remove it, but can’t move to the host any more.',
        { distro }
      )
    : t(
        'wslMove.leftOut.addFolderConfirm',
        'This opens the same folder as a new folder project on the {{distro}} host, outside its group here, and starts {{distro}} if it’s stopped. Its chats, history and automations stay on this computer and don’t come along. The copy here stays until you remove it.',
        { distro }
      )
}

export function wslMoveOutsideFoldersStay(distro: string, t: Translate = translate): string {
  return t(
    'wslMove.leftOut.outsideFoldersStay',
    'Its folders outside {{distro}} don’t come along either. Orca leaves them untouched on disk.',
    { distro }
  )
}
