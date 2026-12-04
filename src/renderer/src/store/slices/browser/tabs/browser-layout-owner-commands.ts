// In layout-owner builds send browser commands before changing state; main frames draw tab/page/profile fields, then window writes page-local state. Refusal preserves tabs.

import {
  sendLayoutApply,
  type WindowLayoutCommand
} from '@/runtime/workspace-layout/commands/layout-apply-send'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { isLayoutOpenAbsenceRefusal } from '../../../../../../shared/workspace-layout/commands/workspace-layout-open-refusal'
import type { BrowserSliceGet } from '../browser-slice-contract'

type BrowserLayoutCommand = Extract<
  WindowLayoutCommand,
  { type: 'openBrowserPage' | 'closeBrowserPage' | 'replaceTabContent' | 'setBrowserTabProfile' }
>

/** Return false for paired-owned layouts and use here directly. Main may route twins to paired servers; shown runs only after frames arrive. */
export function sendBrowserLayoutCommand(
  get: BrowserSliceGet,
  worktreeId: string,
  command: BrowserLayoutCommand,
  write: { here: () => void; shown?: () => void }
): boolean {
  const browserTabId =
    command.type === 'replaceTabContent' ? command.replacement.browserTabId : command.browserTabId
  // A page being added is pending on its tab: a caller acting on the tab's pages waits for it.
  // A page being closed is pending too, so a reply to its close can wait for main's answer.
  const settle =
    command.type === 'openBrowserPage' || command.type === 'closeBrowserPage'
      ? beginPendingTab(command.pageId, worktreeId, command.browserTabId, {
          kind: command.type === 'openBrowserPage' ? 'open' : 'close'
        })
      : () => {}
  const sent = sendLayoutApply(get(), worktreeId, command, {
    apply: () => {
      try {
        write.shown?.()
      } finally {
        settle(browserTabId)
      }
    },
    asToday: () => {
      try {
        write.here()
      } finally {
        settle(browserTabId)
      }
    },
    // A failed call may hide a change main applied, and `page_exists` says main holds the page
    // elsewhere: only a refusal that shows no tab holds the id says none comes.
    refused: (code) => settle(null, isLayoutOpenAbsenceRefusal(code) ? 'absent' : 'unconfirmed')
  })
  if (!sent) {
    // Main was not asked, so this says nothing of what it holds: the caller writes it here.
    settle(null)
  }
  return sent
}
