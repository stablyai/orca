import {
  buildHttpLinkActions,
  httpLinkActionDestinationsFor,
  type HttpLinkActionDestinations
} from '@/lib/browser/navigation/http-link-destinations'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { AppState } from '@/store/types'
import {
  buildFileLinkActions,
  type FileLinkActions,
  type TerminalFileLinkActionDeps
} from '@/components/terminal-pane/links/files/terminal-file-link-actions'
import { routeNativeChatHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import { useAppStore } from '../../../../store/index'
import { useCustomEditorViewStore } from '@/store/plugins/file-editors/plugin-custom-editors'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { resolveNativeChatFileLink, type NativeChatResolvedFileLink } from './native-chat-file-link'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import { resolveNativeChatHttpLinkSourceOwner } from '@/lib/browser/navigation/native-chat-http-link-source-owner'
import { canOpenRemoteLinkInWorkspaceBrowser } from '@/lib/browser/workspace/workspace-browser-route-eligibility'
import { openNativeChatWebLink } from './native-chat-web-link-actions'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import { wakeWslMovedChatHost } from './wsl-moved-chat-host-access'
import type { Translate } from '@/i18n/use-translate'

export function resolveNativeChatHttpLinkRouting(
  state: AppState,
  worktreeId: string,
  url: string
): { sourceOwner: HttpLinkSourceOwner; destinations: HttpLinkActionDestinations } {
  const sourceOwner = resolveNativeChatHttpLinkSourceOwner(state, worktreeId)
  return {
    sourceOwner,
    destinations: httpLinkActionDestinationsFor(
      state.settings,
      sourceOwner,
      canOpenRemoteLinkInWorkspaceBrowser(state, worktreeId, sourceOwner),
      url,
      worktreeId
    )
  }
}

function preferDrawingEditor(fileId: string): void {
  const state = useAppStore.getState()
  const file = firstOpenFileById(state.openFiles, fileId)
  if (!file || file.readOnly || file.isDirty || state.editorDrafts[fileId] !== undefined) {
    return
  }
  if (file.filePath.toLowerCase().endsWith('.excalidraw')) {
    useCustomEditorViewStore.getState().clearSourceChoice(fileId)
  }
}

/** How a chat file link opens; an underlined link must answer every open, so a miss says why. */
export function nativeChatFileOpenDeps(
  target: NativeChatResolvedFileLink,
  context: NativeChatFileLinkContext
): TerminalFileLinkActionDeps {
  return {
    worktreeId: context.worktreeId,
    worktreePath: context.worktreePath,
    runtimeEnvironmentId: context.runtimeEnvironmentId,
    hostFileOnly: true,
    ...(target.htmlHash ? { htmlHash: target.htmlHash } : {}),
    sourceTabId: context.sourceTabId,
    onEditorShown: preferDrawingEditor,
    onOpenFailure: (failure) => showFileLinkOpenFailureToast(target.absolutePath, failure),
    ...(context.wslMove && context.runtimeEnvironmentId
      ? { wakeHost: wakeWslMovedChatHost(context.runtimeEnvironmentId) }
      : {}),
    ...(context.openInOwnerWindow ? { openInOwnerWindow: context.openInOwnerWindow } : {})
  }
}

export function nativeChatFileLinkActions(
  target: NativeChatResolvedFileLink,
  context: NativeChatFileLinkContext,
  t?: Translate
): FileLinkActions {
  return buildFileLinkActions(
    target.absolutePath,
    target.line,
    target.column,
    { ...nativeChatFileOpenDeps(target, context), omitOpenInNewTab: true },
    resolveNativeChatHttpLinkSourceOwner(useAppStore.getState(), context.worktreeId),
    t,
    target.isDirectoryHint ? { directoryHint: true } : undefined
  )
}

export function nativeChatLinkActions(
  href: string,
  context: NativeChatFileLinkContext | null,
  t?: Translate
): FileLinkActions | null {
  if (!context) {
    return null
  }
  const route = routeNativeChatHref(href)
  if (route.kind === 'file') {
    const target = resolveNativeChatFileLink(href, context)
    return target ? nativeChatFileLinkActions(target, context, t) : null
  }
  if (context.wslMove || route.kind !== 'web' || !/^https?:/i.test(route.url)) {
    return null
  }
  const state = useAppStore.getState()
  const { worktreeId, sourceTabId, openWebInOwnerWindow } =
    context.resolveWebLinkSource?.(state) ?? context
  const { sourceOwner, destinations } = resolveNativeChatHttpLinkRouting(
    state,
    worktreeId,
    route.url
  )
  const source = { worktreeId, sourceTabId, sourceOwner, openWebInOwnerWindow }
  return {
    destination: route.url,
    kind: 'url',
    ...buildHttpLinkActions(
      destinations,
      (destination) => openNativeChatWebLink(route.url, source, destination),
      {
        ...source,
        url: route.url,
        openInSourceGroup: () => openNativeChatWebLink(route.url, source, 'orca', true)
      },
      t
    )
  }
}
