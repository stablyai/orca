import type { ILinkProvider } from '@xterm/xterm'
import {
  mayCheckFileLinkTargetUnprompted,
  resolveFileLinkTarget
} from './files/terminal-file-link-target'
import type {
  HttpLinkActionDestinations as TerminalHttpLinkActionDestinations,
  HttpLinkRoutingPreferenceRequester as TerminalLinkRoutingPreferenceRequester
} from '@/lib/browser/navigation/http-link-destinations'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TerminalPaneLifecycleRefs } from '../mounting/use-terminal-pane-lifecycle-refs'
import type { TerminalLinkActionContext } from './terminal-link-action-request'

import {
  type LinkHandlerDeps,
  createFilePathLinkProvider,
  fileLinkHandlers,
  installFilePathLinkClickFallback,
  paneFileLinkHost
} from './files/terminal-link-handlers'
import { useAppStore } from '@/store/index'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  createReplyFileLinkReader,
  type ReplyFileLinkReader
} from './files/terminal-reply-file-links'
import { createTerminalHandleLinkProvider } from './handles/terminal-handle-links'
import { createTerminalAppSchemeLinkProvider } from './terminal-app-scheme-link-provider'
import { installTerminalLinkifierClickPriming } from './gestures/terminal-linkifier-click-priming'
import { installTerminalLinkPointerGesture } from './gestures/terminal-link-pointer-gesture'
import { terminalUrlHovers } from '@/lib/pane-manager/terminal-links/terminal-url-hover'
import { installHttpLinkClickFallback } from './http/terminal-url-link-hit-testing'
import { handleOscLink, opensExternalApp } from './terminal-osc-link-routing'
import { getTerminalExternalAppOpenHint } from './terminal-link-open-hints'
import { resolveTerminalOscLinkText } from '../../../../../shared/terminal/links/recover-truncated-osc-link'
import { refreshLocalHostnameForLink } from './terminal-local-hostname'
import { copyTerminalSelectionFromUserInput } from '../clipboard/terminal-selection-copy'
import { readTerminalClipboardSelection } from '../clipboard/terminal-clipboard-selection-text'
import { installTerminalNativeCopyGutterTrim } from '../clipboard/terminal-native-copy-gutter'
import { installMouseHideWhileTyping } from '../input/pointer/mouse-hide-while-typing'
import {
  isPrimarySelectionEnabled,
  setPrimarySelectionText
} from '@/lib/clipboard/primary-selection/primary-selection'
import { formatTerminalUrlTooltip } from './terminal-url-tooltip'
import { terminalSelectionExceedsPrimaryLimit } from '../input/selection/terminal-primary-selection-limit'
import { seedStartupSessionRestoredBanner } from '../session-restore/session-restored-banner-pane-state'

type PaneLinkContext = {
  pane: ManagedPane
  managerRef: React.RefObject<PaneManager | null>
  settingsRef: React.RefObject<GlobalSettings | null | undefined>
  refs: Pick<
    TerminalPaneLifecycleRefs,
    | 'linkProviderDisposablesRef'
    | 'terminalHandleLinkDisposablesRef'
    | 'linkifierClickPrimingDisposablesRef'
    | 'linkPointerGesturesRef'
    | 'fileLinkClickFallbackDisposablesRef'
    | 'httpLinkClickFallbackDisposablesRef'
    | 'selectionDisposablesRef'
    | 'nativeCopyDisposablesRef'
    | 'selectionCaptureTimersRef'
    | 'mouseHideDisposablesRef'
  >
  linkDeps: LinkHandlerDeps
  fileOpenLinkHint: string
  requestOpenLinksInAppPreference: TerminalLinkRoutingPreferenceRequester
  getHttpLinkSourceOwnerForPane: (paneId: number) => HttpLinkSourceOwner
  getHttpLinkActionDestinations: (
    paneId: number,
    url?: string
  ) => TerminalHttpLinkActionDestinations
  getLinkActionContext: (paneId: number) => TerminalLinkActionContext | null
  getPaneLinkCwd: (paneId: number) => string
  getUrlOpenLinkHint: (paneId: number) => string
  onShowSessionRestoredBanner: (paneId: number) => void
  ptyStartup: Parameters<typeof seedStartupSessionRestoredBanner>[0]
}

export function installTerminalPaneLinkHandling(context: PaneLinkContext): void {
  const {
    pane,
    managerRef,
    settingsRef,
    refs,
    linkDeps,
    fileOpenLinkHint,
    requestOpenLinksInAppPreference,
    getHttpLinkSourceOwnerForPane,
    getHttpLinkActionDestinations,
    getLinkActionContext,
    getPaneLinkCwd,
    getUrlOpenLinkHint,
    onShowSessionRestoredBanner,
    ptyStartup
  } = context
  const linkPointerGesture = installTerminalLinkPointerGesture(pane.terminal)
  refs.linkPointerGesturesRef.current.set(pane.id, linkPointerGesture)
  const paneKey = linkDeps.sourceTabId && makePaneKey(linkDeps.sourceTabId, pane.leafId)
  const readStatus = () =>
    paneKey ? useAppStore.getState().agentStatusByPaneKey.get(paneKey) : undefined
  const readReplyLinks = createReplyFileLinkReader(readStatus, () => pane.terminal.buffer.active)
  const replyLinks = pane.terminal.registerLinkProvider(
    createReplyFileLinkProvider(pane, linkDeps, readReplyLinks, fileOpenLinkHint)
  )
  const pathLinks = pane.terminal.registerLinkProvider(
    createFilePathLinkProvider(pane.id, linkDeps, fileOpenLinkHint)
  )
  const appSchemeLinks = pane.terminal.registerLinkProvider(
    createTerminalAppSchemeLinkProvider(
      pane.terminal,
      pane.linkTooltip,
      () => settingsRef.current?.terminalAllowedLinkSchemes
    )
  )
  refs.linkProviderDisposablesRef.current.set(pane.id, {
    dispose: () => {
      replyLinks.dispose()
      pathLinks.dispose()
      appSchemeLinks.dispose()
    }
  })
  refs.terminalHandleLinkDisposablesRef.current.set(
    pane.id,
    pane.terminal.registerLinkProvider(
      createTerminalHandleLinkProvider({
        getTerminal: () =>
          managerRef.current?.getPanes().find((candidate) => candidate.id === pane.id)?.terminal ??
          null,
        getRuntimeEnvironmentId: () => linkDeps.getRuntimeEnvironmentIdForPane?.(pane.id) ?? null,
        linkTooltip: pane.linkTooltip,
        getLinkActionContext: () => getLinkActionContext(pane.id)
      })
    )
  )
  refs.linkifierClickPrimingDisposablesRef.current.set(
    pane.id,
    installTerminalLinkifierClickPriming(pane.terminal)
  )
  refs.fileLinkClickFallbackDisposablesRef.current.set(
    pane.id,
    installFilePathLinkClickFallback(pane.id, pane.terminal, linkDeps, readReplyLinks)
  )
  refs.httpLinkClickFallbackDisposablesRef.current.set(
    pane.id,
    installHttpLinkClickFallback(pane.terminal, {
      ...linkDeps,
      getSourceOwner: () => getHttpLinkSourceOwnerForPane(pane.id),
      requestOpenLinksInAppPreference,
      getLinkActionContext: () => getLinkActionContext(pane.id),
      getActionDestinations: (url) => getHttpLinkActionDestinations(pane.id, url)
    })
  )
  seedStartupSessionRestoredBanner(ptyStartup, pane.id, onShowSessionRestoredBanner)

  refs.nativeCopyDisposablesRef.current.set(
    pane.id,
    installTerminalNativeCopyGutterTrim(pane.terminal)
  )
  refs.selectionDisposablesRef.current.set(
    pane.id,
    pane.terminal.onSelectionChange(() => {
      const shouldWritePrimarySelection = isPrimarySelectionEnabled()
      const shouldWriteClipboard = settingsRef.current?.terminalClipboardOnSelect === true
      if (!shouldWritePrimarySelection && !shouldWriteClipboard) {
        return
      }
      if (!pane.terminal.hasSelection()) {
        return
      }
      if (
        shouldWritePrimarySelection &&
        !shouldWriteClipboard &&
        terminalSelectionExceedsPrimaryLimit(pane.terminal)
      ) {
        return
      }
      if (shouldWritePrimarySelection) {
        const existingTimer = refs.selectionCaptureTimersRef.current.get(pane.id)
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer)
        }
        const timer = window.setTimeout(() => {
          refs.selectionCaptureTimersRef.current.delete(pane.id)
          if (!isPrimarySelectionEnabled() || !pane.terminal.hasSelection()) {
            return
          }
          if (terminalSelectionExceedsPrimaryLimit(pane.terminal)) {
            return
          }
          const selection = readTerminalClipboardSelection(pane.terminal)
          if (selection) {
            setPrimarySelectionText(selection)
          }
        }, 100)
        refs.selectionCaptureTimersRef.current.set(pane.id, timer)
      }
      if (!shouldWriteClipboard) {
        return
      }
      void copyTerminalSelectionFromUserInput(pane.terminal, 'selection').catch(() => {})
    })
  )
  if (settingsRef.current?.terminalMouseHideWhileTyping) {
    refs.mouseHideDisposablesRef.current.set(
      pane.id,
      installMouseHideWhileTyping(pane.terminal, pane.container)
    )
  }

  let oscTooltipHoverToken = 0
  pane.terminal.options.linkHandler = {
    allowNonHttpProtocols: true,
    activate: (event, text, range) => {
      const resolvedText = resolveTerminalOscLinkText(text, pane.terminal.buffer?.active, range)
      const handled = handleOscLink(resolvedText, event as MouseEvent | undefined, {
        ...linkDeps,
        startupCwd: getPaneLinkCwd(pane.id),
        runtimeEnvironmentId: linkDeps.getRuntimeEnvironmentIdForPane?.(pane.id) ?? null,
        terminalHandle: linkDeps.getRuntimeTerminalHandleForPane?.(pane.id) ?? null,
        sourceOwner: getHttpLinkSourceOwnerForPane(pane.id),
        requestOpenLinksInAppPreference,
        linkActionContext: getLinkActionContext(pane.id),
        actionDestinations: getHttpLinkActionDestinations(pane.id, resolvedText),
        // Why alternate only: after Codex exits, shell output such as a nested ssh can name any host.
        fileLinksNamePaneHost:
          pane.terminal.buffer?.active.type === 'alternate' && readStatus()?.agentType === 'codex'
      })
      if (handled) {
        pane.terminal.clearSelection()
      }
    },
    hover: (event, text, range) => {
      const resolvedText = resolveTerminalOscLinkText(text, pane.terminal.buffer?.active, range)
      terminalUrlHovers.get(pane.terminal)?.hover(event, resolvedText, range)
      refreshLocalHostnameForLink(resolvedText)
      oscTooltipHoverToken += 1
      const hoverToken = oscTooltipHoverToken
      const hint = opensExternalApp(resolvedText)
        ? getTerminalExternalAppOpenHint()
        : getUrlOpenLinkHint(pane.id)
      pane.linkTooltip.textContent = `${resolvedText} (${hint})`
      pane.linkTooltip.style.display = ''
      void formatTerminalUrlTooltip(
        resolvedText,
        hint,
        getHttpLinkSourceOwnerForPane(pane.id)
      ).then((nextText) => {
        if (hoverToken === oscTooltipHoverToken && nextText) {
          pane.linkTooltip.textContent = nextText
        }
      })
    },
    leave: () => {
      terminalUrlHovers.get(pane.terminal)?.leave()
      oscTooltipHoverToken += 1
      pane.linkTooltip.style.display = 'none'
    }
  }
}

function createReplyFileLinkProvider(
  pane: ManagedPane,
  deps: LinkHandlerDeps,
  readReplyLinks: ReplyFileLinkReader,
  openLinkHint: string
): ILinkProvider {
  return {
    provideLinks: (row, callback) => {
      const links = readReplyLinks(row).flatMap(({ parsed, range, cwd, isBufferValid }) => {
        const host = paneFileLinkHost(
          deps,
          pane.id,
          cwd ?? deps.getPaneLinkCwd?.(pane.id) ?? deps.startupCwd
        )
        const target = resolveFileLinkTarget(parsed, host)
        if (!target || !mayCheckFileLinkTargetUnprompted(target, host)) {
          return []
        }
        const terminalHandle = deps.getRuntimeTerminalHandleForPane?.(pane.id) ?? null
        return [
          {
            range,
            text: parsed.displayText,
            isBufferValid,
            ...fileLinkHandlers(
              pane,
              deps,
              target,
              host.runtimeEnvironmentId,
              terminalHandle,
              openLinkHint,
              { isBufferValid }
            )
          }
        ]
      })
      callback(links.length ? links : undefined)
    }
  }
}

export type { PaneLinkContext }
