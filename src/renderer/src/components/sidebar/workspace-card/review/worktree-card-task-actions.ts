import type { MouseEvent } from 'react'
import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

/** Row-menu actions for the card's own issue or task; each one dismisses the hovercard. */
export type WorktreeCardTaskActionHandlers = {
  onCopyLink: (url: string) => void
  onEditIssue?: (event: MouseEvent) => void
  onOpenGitHubIssueInOrca?: (event: MouseEvent) => void
  onOpenIssueInBrowser?: (url: string) => void
  onOpenLinearIssueInOrca?: (event: MouseEvent) => void
}

async function copyWorkItemLink(url: string): Promise<void> {
  // Electron clipboard IPC survives nested overlays that can lose browser activation.
  await copyClipboardText({
    text: url,
    failureMessage: translate(
      'auto.components.sidebar.WorktreeCardMeta.copyLinkFailure',
      'Failed to copy link'
    ),
    successMessage: translate(
      'auto.components.sidebar.WorktreeCardMeta.copyLinkSuccess',
      '{{value0}} copied',
      {
        value0: translate('auto.components.sidebar.WorktreeCardMeta.issueLinkLabel', 'Issue link')
      }
    )
  })
}

function dismissing<T>(
  closeHover: () => void,
  run: ((arg: T) => void) | undefined
): ((arg: T) => void) | undefined {
  return run
    ? (arg) => {
        closeHover()
        run(arg)
      }
    : undefined
}

export function getWorktreeCardTaskActions(
  closeHover: () => void,
  handlers: Omit<WorktreeCardTaskActionHandlers, 'onCopyLink'>
): WorktreeCardTaskActionHandlers {
  return {
    onCopyLink: (url) => {
      closeHover()
      void copyWorkItemLink(url)
    },
    // Why: editing opens a dialog that owns its own dismissal of the card.
    onEditIssue: handlers.onEditIssue,
    onOpenGitHubIssueInOrca: dismissing(closeHover, handlers.onOpenGitHubIssueInOrca),
    onOpenIssueInBrowser: dismissing(closeHover, handlers.onOpenIssueInBrowser),
    onOpenLinearIssueInOrca: dismissing(closeHover, handlers.onOpenLinearIssueInOrca)
  }
}
