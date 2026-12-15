// An item's file link uses Topo's standard file-link action popover, confined to its bot's folder:
// a bot wrote the path, so unlike a chat link a click is no grant to read elsewhere or open a folder.
// Never a browser or another app, even for HTML.
import type { MouseEvent as ReactMouseEvent } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  buildFileLinkActions,
  type TerminalFileLinkActionDeps
} from '@/components/terminal-pane/links/files/terminal-file-link-actions'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { isPathInsideWorktree } from '../../../../../shared/terminal/links/terminal-links'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { resolveNativeChatFileLink } from '../../native-chat/links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '../../native-chat/links/actions/native-chat-file-link-context'
import { nativeChatPlainLinkClickBehavior } from '../../native-chat/links/actions/native-chat-link-click-behavior'
import type { NativeChatLinkActionRequestHost } from '../../native-chat/links/actions/native-chat-link-click-context'
import { resolveNativeChatHttpLinkSourceOwner } from '../../native-chat/links/actions/native-chat-http-link-source-owner'

export type BotItemFileContext = {
  fileLinkContext: NativeChatFileLinkContext
  runtimeContext: RuntimeFileOperationArgs
}

function refuse(path: string): void {
  toast.error(
    translate('bots.items.link.fileOutside', "{{path}} isn't in this bot's folder", { path })
  )
}

function refuseFolder(path: string): void {
  toast.error(translate('bots.items.link.fileIsFolder', '{{path}} is a folder', { path }))
}

function resolveBotItemFileTarget(path: string, context: BotItemFileContext) {
  const { worktreeId, worktreePath } = context.fileLinkContext
  const href = createNativeChatFileHref(path, 'literal')
  const t = resolveNativeChatFileLink(href, context.fileLinkContext)
  if (!t) {
    return null
  }
  const abs = t.absolutePath
  if (
    isPathInsideWorktree(abs, worktreePath, {
      foldUnicode: worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath)
    })
  ) {
    return { filePath: abs, worktreeId, worktreePath }
  }
  if (!/^(?:[a-zA-Z]:[\\/]|[/\\])/.test(path)) {
    return null
  }
  const hostId = getRuntimeTargetHostId(context.runtimeContext.target)
  const ids = new Set(readHostBots(hostId).map((e) => e.folderWorkspaceId))
  const f = selectFolderWorkspaces(useAppStore.getState()).find(
    (e) =>
      !e.connectionId &&
      getRepoExecutionHostId(e) === hostId &&
      ids.has(e.id) &&
      isPathInsideWorktree(abs, e.folderPath, {
        foldUnicode: worktreeHostFoldsUnicodeSpellings(folderWorkspaceKey(e.id), e.folderPath)
      })
  )
  return f
    ? { filePath: abs, worktreeId: folderWorkspaceKey(f.id), worktreePath: f.folderPath }
    : null
}

/** The path, resolved in the bot's folder (or a same-host bot folder for reassigned absolute links). */
export function botItemFilePath(path: string, context: BotItemFileContext): string | null {
  return resolveBotItemFileTarget(path, context)?.filePath ?? null
}

export type BotItemFileLinkClickEvent = Pick<
  ReactMouseEvent<HTMLElement>,
  'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'detail' | 'clientX' | 'clientY'
> & {
  currentTarget: Pick<HTMLElement, 'isConnected' | 'focus' | 'getBoundingClientRect'>
  preventDefault: () => void
  stopPropagation: () => void
}

export function handleBotItemFileLinkClick(
  path: string,
  context: BotItemFileContext,
  event: BotItemFileLinkClickEvent,
  linkActionHost: NativeChatLinkActionRequestHost | null
): boolean {
  const resolved = resolveBotItemFileTarget(path, context)
  if (!resolved) {
    event.preventDefault()
    event.stopPropagation()
    refuse(path)
    return false
  }
  const state = useAppStore.getState()
  const deps: TerminalFileLinkActionDeps = {
    worktreeId: resolved.worktreeId,
    worktreePath: resolved.worktreePath,
    runtimeEnvironmentId: context.fileLinkContext.runtimeEnvironmentId,
    hostFileOnly: true,
    omitOpenInNewTab: true,
    confineToWorktree: true,
    sourceTabId:
      selectFocusedTab(state, resolved.worktreeId)?.id ?? context.fileLinkContext.sourceTabId,
    onContainmentRefused: (reason) =>
      reason === 'is-directory' ? refuseFolder(path) : refuse(path),
    onOpenFailure: (failure) => showFileLinkOpenFailureToast(path, failure)
  }
  if (isTerminalLinkDirectActivation(event)) {
    event.preventDefault()
    event.stopPropagation()
    openDetectedFilePath(resolved.filePath, null, null, {
      ...deps,
      openWithSystemDefault: Boolean(event.shiftKey)
    })
    return true
  }
  if (!isTerminalLinkActionActivation(event)) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  const behavior = nativeChatPlainLinkClickBehavior(state.settings)
  if (behavior === 'actions' && linkActionHost) {
    const anchor = event.currentTarget
    const keyboardAnchor = event.detail === 0 ? anchor.getBoundingClientRect() : null
    linkActionHost.request({
      anchorX: keyboardAnchor?.left ?? event.clientX,
      anchorY: keyboardAnchor?.bottom ?? event.clientY,
      restoreFocus: () =>
        (anchor.isConnected ? anchor : linkActionHost.rootRef.current)?.focus({
          preventScroll: true
        }),
      ...buildFileLinkActions(
        resolved.filePath,
        null,
        null,
        deps,
        resolveNativeChatHttpLinkSourceOwner(state, resolved.worktreeId)
      )
    })
    return false
  }
  // Explicit chip/row buttons still open directly when plain link clicks are set to 'open' or 'none'.
  openDetectedFilePath(resolved.filePath, null, null, {
    ...deps,
    openWithSystemDefault: false
  })
  return true
}
