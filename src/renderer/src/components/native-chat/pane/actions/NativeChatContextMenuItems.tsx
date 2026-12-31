import {
  Copy,
  ExternalLink,
  FileText,
  Globe,
  History,
  Quote,
  Reply,
  Search,
  Trash2
} from 'lucide-react'
import {
  useNativeChatRewindConfirm,
  useNativeChatSlackMirrorContext
} from '../../slack-mirror/native-chat-slack-mirror'
import { startNativeChatReply } from '../../composer/reply/native-chat-reply-context'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import { useTranslate } from '@/i18n/use-translate'
import { formatKeybindingList } from '#shared/keybindings/formatting'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { beginAsyncClipboardCopy, copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import {
  toCodeClipboardText,
  withoutRenderedCodeNewline
} from '@/lib/clipboard/clipboard-line-endings'
import {
  selectionMarkdownSource,
  type FlowContent
} from '../../selection-quotes/native-chat-selection-markdown-tree'
import type { NativeChatContextMenuTarget } from './native-chat-context-menu-target'
import type { NativeChatRewindSurface } from '../../messages/actions/use-native-chat-rewind-host'

export function NativeChatSelectionCopyMenuItem({ text }: { text: string }): React.JSX.Element {
  const t = useTranslate()
  const failureMessage = t('components.native-chat.composerWorkspace.copyFailed', 'Failed to copy')
  return (
    <DropdownMenuItem onSelect={() => void copyClipboardText({ text, failureMessage })}>
      <Copy />
      {t('auto.components.nativeChat.contextMenu.copy', 'Copy')}
      <DropdownMenuShortcut>
        {formatKeybindingList(['Mod+C'], getShortcutPlatform())}
      </DropdownMenuShortcut>
    </DropdownMenuItem>
  )
}

async function copySelectionMarkdown(blocks: FlowContent[], failureMessage: string): Promise<void> {
  const isCurrent = beginAsyncClipboardCopy()
  const text = await selectionMarkdownSource(blocks)
  if (isCurrent()) {
    await copyClipboardText({ text, failureMessage })
  }
}

function copyText(text: string): void {
  // Best-effort, as the row Copy buttons are: the clipboard can reject when unfocused.
  window.api.ui.writeClipboardText(text).catch(() => {})
}

/** The rows for what was right-clicked: each reuses the action its hover or click surface runs. */
export function NativeChatContextMenuTargetItems({
  target,
  onQuote,
  rewind
}: {
  target: NativeChatContextMenuTarget
  onQuote: (text: string) => void
  rewind: NativeChatRewindSurface | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const {
    quoteText,
    selectionMarkdown,
    link,
    codeText,
    messageText,
    rewindItemId,
    slackPostedItemId,
    replyTo
  } = target
  const slackMirror = useNativeChatSlackMirrorContext()
  const linkRows = link ? [link.primary, link.alternate, ...(link.secondaryActions ?? [])] : []
  return (
    <>
      {selectionMarkdown ? (
        <DropdownMenuItem
          onSelect={() =>
            void copySelectionMarkdown(
              selectionMarkdown,
              t('components.native-chat.composerWorkspace.copyFailed', 'Failed to copy')
            )
          }
        >
          <Copy />
          {t('components.native-chat.copySelectionAsMarkdown', 'Copy as Markdown')}
        </DropdownMenuItem>
      ) : null}
      {quoteText ? (
        <DropdownMenuItem onSelect={() => onQuote(quoteText)}>
          <Quote />
          {t('components.native-chat.addSelectionToChat', 'Add to Chat')}
        </DropdownMenuItem>
      ) : null}
      {linkRows.map((action) =>
        action ? (
          <DropdownMenuItem key={action.label} onSelect={() => void action.run()}>
            <LinkActionIcon action={action} />
            {action.label}
          </DropdownMenuItem>
        ) : null
      )}
      {link ? (
        <DropdownMenuItem onSelect={() => copyText(link.destination)}>
          <Copy />
          {link.kind === 'url'
            ? t('auto.components.terminal.pane.TerminalLinkActionPopover.copyLink', 'Copy link')
            : t('auto.components.activity.ActivityThreadContextMenu.copyPath', 'Copy Path')}
        </DropdownMenuItem>
      ) : null}
      {codeText ? (
        <DropdownMenuItem
          onSelect={() => copyText(toCodeClipboardText(withoutRenderedCodeNewline(codeText)))}
        >
          <Copy />
          {t('components.native-chat.copyCode', 'Copy code')}
        </DropdownMenuItem>
      ) : null}
      {messageText ? (
        <DropdownMenuItem onSelect={() => copyText(messageText)}>
          <Copy />
          {t('components.native-chat.copyMessage.copy', 'Copy message')}
        </DropdownMenuItem>
      ) : null}
      {replyTo ? (
        <DropdownMenuItem onSelect={() => startNativeChatReply(replyTo.from, replyTo.source)}>
          <Reply />
          {t('components.native-chat.reply.action', 'Reply')}
        </DropdownMenuItem>
      ) : null}
      {rewindItemId && rewind ? (
        <NativeChatRewindMenuItem itemId={rewindItemId} rewind={rewind} />
      ) : null}
      {slackPostedItemId && slackMirror ? (
        <DropdownMenuItem onSelect={() => void slackMirror.post(slackPostedItemId, 'delete')}>
          <Trash2 />
          {t('components.native-chat.slackMirror.delete', 'Delete from Slack')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}

export function NativeChatFindMenuItem({ onSelect }: { onSelect: () => void }): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStoreKey('keybindings')
  const shortcut = formatOptionalPrimaryShortcutLabel('chat.find', keybindings)
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <Search />
      {t('components.native-chat.find.label', 'Find in chat')}
      {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
    </DropdownMenuItem>
  )
}

/** The hover rewind button's action, disabled with its reason when the button would be. */
function NativeChatRewindMenuItem({
  itemId,
  rewind
}: {
  itemId: string
  rewind: NativeChatRewindSurface
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useNativeChatRewindConfirm()
  return (
    <DropdownMenuItem
      disabled={Boolean(rewind.disabledReason)}
      onSelect={() => void rewind.request(itemId, confirm)}
    >
      <History />
      <span className="grid min-w-0 flex-1">
        {t('components.native-chat.rewind.action', 'Rewind to here')}
        {/* A disabled row cannot show the button's tooltip, so its reason sits under the label,
            wrapping to the other rows' width (contain-inline-size) instead of widening the menu. */}
        {rewind.disabledReason ? (
          <span className="text-xs whitespace-normal text-muted-foreground contain-inline-size">
            {rewind.disabledReason}
          </span>
        ) : null}
      </span>
    </DropdownMenuItem>
  )
}

function LinkActionIcon({ action }: { action: LinkAction }): React.JSX.Element {
  if (action.external === true) {
    return <ExternalLink />
  }
  return action.external === false ? <Globe /> : <FileText />
}
