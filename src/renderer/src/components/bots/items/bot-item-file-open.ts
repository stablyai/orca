// An item's file link uses Orca's standard file-link action popover, confined to its bot's folder:
// a bot wrote the path, so unlike a chat link a click is no grant to read elsewhere or open a folder.
// In a group's panel it opens beside the room, as the room's chat links do, not in the bot's own chat.
import type { MouseEvent as ReactMouseEvent } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { botTarget } from '@/lib/bot-hosts'
import { routeBotOpen, type RoutableBotHome } from '@/lib/workspace/ownership/route-bot-open'
import { isCurrentTabWindowWorkspace } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  buildFileLinkActions,
  type TerminalFileLinkActionDeps
} from '@/components/terminal-pane/links/files/terminal-file-link-actions'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import type {
  ConfinedFolder,
  TerminalFileOpenDeps
} from '@/components/terminal-pane/links/files/terminal-file-open-deps'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkDirectActivation
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { isPathInsideWorktree } from '../../../../../shared/terminal/links/terminal-links'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { resolveNativeChatFileLink } from '../../native-chat/links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '../../native-chat/links/actions/native-chat-file-link-context'
import { showFileLinkUnresolvedToast } from '../../native-chat/links/actions/native-chat-file-link-toasts'
import { nativeChatFileOpenDeps } from '../../native-chat/links/actions/native-chat-link-target-actions'
import { nativeChatPlainLinkClickBehavior } from '../../native-chat/links/actions/native-chat-link-click-behavior'
import type { NativeChatLinkActionRequestHost } from '../../native-chat/links/actions/native-chat-link-click-context'
import { resolveNativeChatHttpLinkSourceOwner } from '../../native-chat/links/actions/native-chat-http-link-source-owner'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotOpenFileTarget } from '../../../../../shared/window-ownership/bot-open-request'
import {
  getActiveBotItemFileNoteSource,
  rememberBotItemFileNoteSource
} from './bot-item-file-note-source'

export type BotItemFileContext = {
  /** Where opens land: the bot's folder, or a group room's home with the bot's folder as pathBase. */
  fileLinkContext: NativeChatFileLinkContext
  /** The bot's own folder. */
  runtimeContext: RuntimeFileOperationArgs & ConfinedFolder
  ownerBot?: RoutableBotHome
}

function refuse(path: string): void {
  toast.error(
    translate('bots.items.link.fileOutside', "{{path}} isn't in this bot's folder", { path })
  )
}

export function showBotItemFileOpenFailedToast(path: string): void {
  const file = path.split(/[\\/]/).pop() || path
  toast.error(translate('bots.items.link.fileOpenFailed', "Couldn't open {{file}}", { file }))
}

function refuseFolder(path: string): void {
  toast.error(translate('bots.items.link.fileIsFolder', '{{path}} is a folder', { path }))
}

function resolveBotItemFileTarget(path: string, context: BotItemFileContext) {
  const { worktreeId, worktreePath } = context.runtimeContext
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
    return { filePath: abs, confineTo: { worktreeId, worktreePath } }
  }
  if (!/^(?:[a-zA-Z]:[\\/]|[/\\])/.test(path)) {
    return null
  }
  const hostId = getRuntimeTargetHostId(context.runtimeContext.target)
  const botsByFolder = new Map(readHostBots(hostId).map((e) => [e.folderWorkspaceId, e]))
  const f = selectFolderWorkspaces(useAppStore.getState()).find(
    (e) =>
      !e.connectionId &&
      getRepoExecutionHostId(e) === hostId &&
      botsByFolder.has(e.id) &&
      isPathInsideWorktree(abs, e.folderPath, {
        foldUnicode: worktreeHostFoldsUnicodeSpellings(folderWorkspaceKey(e.id), e.folderPath)
      })
  )
  return f
    ? {
        filePath: abs,
        confineTo: { worktreeId: folderWorkspaceKey(f.id), worktreePath: f.folderPath },
        siblingBot: botsByFolder.get(f.id)
      }
    : null
}

export function createBotItemOwnerRoute(
  bot: RoutableBotHome,
  confined: boolean
): NonNullable<TerminalFileOpenDeps['openInOwnerWindow']> {
  return ({ filePath, line, column, destination }) => {
    // A tab window can share a workspace owned by another window.
    if (isCurrentTabWindowWorkspace(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)) {
      return false
    }
    const position =
      line !== null && line > 0
        ? { line, ...(column !== null && column > 0 ? { column } : {}) }
        : {}
    const noteSource = getActiveBotItemFileNoteSource()
    const target: BotOpenFileTarget = {
      kind: 'file',
      path: filePath,
      ...position,
      confined,
      ...(destination ? { destination } : {}),
      ...(noteSource?.itemUid
        ? {
            itemUid: noteSource.itemUid,
            ...(noteSource.title ? { itemTitle: noteSource.title } : {})
          }
        : {})
    }
    return routeBotOpen(bot, target, (ok) => {
      if (!ok) {
        showBotItemFileOpenFailedToast(filePath)
      }
    })
  }
}

function botItemFileDeps(
  path: string,
  { confineTo }: { confineTo: ConfinedFolder },
  context: BotItemFileContext
): TerminalFileLinkActionDeps {
  const inRoom = context.fileLinkContext.worktreeId !== context.runtimeContext.worktreeId
  const { worktreeId, worktreePath } = inRoom ? context.fileLinkContext : confineTo
  return {
    worktreeId,
    worktreePath,
    runtimeEnvironmentId: context.fileLinkContext.runtimeEnvironmentId,
    hostFileOnly: true,
    omitOpenInNewTab: true,
    confineTo,
    sourceTabId:
      selectFocusedTab(useAppStore.getState(), worktreeId)?.id ??
      context.fileLinkContext.sourceTabId,
    onContainmentRefused: (reason) =>
      reason === 'is-directory' ? refuseFolder(path) : refuse(path),
    onOpenFailure: (failure) => showFileLinkOpenFailureToast(path, failure)
  }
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
  const baseDeps = botItemFileDeps(path, resolved, context)
  // Only an open landing in a bot's own folder goes to the window that shows that bot.
  const routeBot =
    baseDeps.worktreeId === resolved.confineTo.worktreeId
      ? (resolved.siblingBot ?? context.ownerBot)
      : undefined
  const deps: TerminalFileLinkActionDeps = {
    ...baseDeps,
    ...(routeBot ? { openInOwnerWindow: createBotItemOwnerRoute(routeBot, true) } : {})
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
        resolveNativeChatHttpLinkSourceOwner(state, deps.worktreeId)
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

// Rebuild the context without a routing callback so async resolution cannot bounce back.
export function openRoutedBotItemFile(
  bot: Bot,
  target: BotOpenFileTarget,
  worktreePath: string
): void {
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const runtimeTarget = botTarget(bot)
  const fileLinkContext: NativeChatFileLinkContext = {
    worktreeId,
    worktreePath,
    runtimeEnvironmentId: runtimeTargetEnvironmentId(runtimeTarget),
    sourceTabId: selectFocusedTab(useAppStore.getState(), worktreeId)?.id
  }
  // Literal hrefs resolve without a position, so the sender's line and column are passed as is.
  const line = target.line ?? null
  const column = target.column ?? null
  const destination: Partial<TerminalFileOpenDeps> =
    target.destination === 'editor'
      ? { explicitDestination: 'editor' }
      : target.destination === 'orca-browser'
        ? { browserDestination: 'orca' }
        : {}
  if (!target.confined) {
    const link = resolveNativeChatFileLink(
      createNativeChatFileHref(target.path, 'literal'),
      fileLinkContext
    )
    if (!link) {
      showFileLinkUnresolvedToast(target.path)
      return
    }
    openDetectedFilePath(link.absolutePath, line, column, {
      ...nativeChatFileOpenDeps(link, fileLinkContext),
      ...destination
    })
    return
  }
  const context: BotItemFileContext = {
    fileLinkContext,
    runtimeContext: { target: runtimeTarget, worktreeId, worktreePath }
  }
  const resolved = resolveBotItemFileTarget(target.path, context)
  if (!resolved) {
    refuse(target.path)
    return
  }
  const sourceBotItem = target.itemUid
    ? {
        botId: bot.id,
        hostId: bot.hostId,
        itemUid: target.itemUid,
        ...(target.itemTitle ? { title: target.itemTitle } : {})
      }
    : undefined
  if (sourceBotItem) {
    rememberBotItemFileNoteSource(resolved.confineTo.worktreeId, resolved.filePath, {
      ...sourceBotItem,
      botWorktreeId: context.runtimeContext.worktreeId,
      botWorktreePath: context.runtimeContext.worktreePath
    })
  }
  openDetectedFilePath(resolved.filePath, line, column, {
    ...botItemFileDeps(target.path, resolved, context),
    ...destination,
    ...(sourceBotItem ? { sourceBotItem } : {})
  })
}
