import { isChatAttachmentStorePath } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { createMobileFilePreviewHref } from '../preview/mobile-file-preview-route'
import { useCallback, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { ParsedFileLinkLocation } from '../../../../src/shared/file-links/file-link-location'
import type { TerminalFileTapFallback } from '../../terminal/webview/terminal-webview-contract'
import { hostStackRouteHref } from '../../navigation/host-stack-navigation'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { triggerSelection } from '../../platform/haptics/haptics'
import { openMobileFileTap, type FileTapSessionTab } from './mobile-file-tap-open'
import { resolveTerminalFileTapFailure } from './mobile-file-tap-fallback'
import { mobileSessionRouteTarget } from '../../session/mobile-session-route'
import { openMobileNativeChatFileTap } from '../../session/native-chat/visual/mobile-native-chat-open-file'
import { resolveMobileNativeChatShareableFile } from '../../session/native-chat/links/mobile-native-chat-shareable-file'
import type { ShareableFile } from '../../platform/file-sharing/file-sharer-contract'
import { createClientAuthorityEpoch } from '../../transport/connection/client-authority-epoch'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

type MobileFileTapHandlerOptions<T extends FileTapSessionTab> = {
  client: (UnvalidatedRpcRequestPort & { getGeneration?: () => number }) | null
  hostId: string
  worktreeId: string
  worktreeName?: string
  structuredAttachments?: boolean
  nativeChatSessionId: string | null
  activeHandleRef: MutableRefObject<string | null>
  terminalCwdRef: MutableRefObject<Map<string, string>>
  fetchSessionTabs: () => Promise<void>
  getSessionTabs: () => readonly T[]
  getActiveSessionTabId: () => string | null
  getActiveSessionTabType: () => string | null
  switchSessionTab: (tab: T) => void
  scheduleDelayedAction: (callback: () => void, delayMs: number) => unknown
  reportChatTapFailure: (message: string) => void
  getSendCompletionGeneration: () => number
  getTerminalInteractionGeneration?: () => number
  getLiveInteractionGeneration?: () => number
  onUnresolvedTerminalTap?: (handle: string) => void
  onUnresolvedTerminalClick?: (handle: string, bytes: string) => void
}

// Share stable dispatch-time handlers and activation sequence so newer terminal/chat file taps supersede in-flight opens.
export function useMobileFileTapHandlers<T extends FileTapSessionTab>(
  options: MobileFileTapHandlerOptions<T>
): {
  handleFileTap: (
    handle: string,
    candidates: readonly ParsedFileLinkLocation[],
    fallback?: TerminalFileTapFallback
  ) => void
  handleNativeChatFileTap: (pathText: string, cwd?: string) => void
  resolveNativeChatShareableFile: (pathText: string, cwd?: string) => Promise<ShareableFile>
} {
  const {
    activeHandleRef,
    client,
    fetchSessionTabs,
    getActiveSessionTabId,
    getActiveSessionTabType,
    getSessionTabs,
    getSendCompletionGeneration,
    getTerminalInteractionGeneration,
    getLiveInteractionGeneration,
    hostId,
    nativeChatSessionId,
    onUnresolvedTerminalClick,
    onUnresolvedTerminalTap,
    structuredAttachments,
    scheduleDelayedAction,
    reportChatTapFailure,
    switchSessionTab,
    terminalCwdRef,
    worktreeId,
    worktreeName
  } = options
  const router = useWorkspaceRouteHandoff()
  const routerRef = useRef(router)
  const executionHost = useWorkspaceExecutionHost()
  const authorityRef = useRef(createClientAuthorityEpoch())
  const optionsRef = useRef(options)
  const activationSeqRef = useRef(0)

  useLayoutEffect(() => {
    routerRef.current = router
    authorityRef.current.update({ client, hostId, executionHost, worktreeId })
    optionsRef.current = {
      activeHandleRef,
      client,
      fetchSessionTabs,
      getActiveSessionTabId,
      getActiveSessionTabType,
      getSessionTabs,
      getSendCompletionGeneration,
      getTerminalInteractionGeneration,
      getLiveInteractionGeneration,
      hostId,
      nativeChatSessionId,
      onUnresolvedTerminalClick,
      onUnresolvedTerminalTap,
      structuredAttachments,
      scheduleDelayedAction,
      reportChatTapFailure,
      switchSessionTab,
      terminalCwdRef,
      worktreeId,
      worktreeName
    }
  }, [
    activeHandleRef,
    client,
    executionHost,
    fetchSessionTabs,
    getActiveSessionTabId,
    getActiveSessionTabType,
    getSessionTabs,
    getSendCompletionGeneration,
    getTerminalInteractionGeneration,
    getLiveInteractionGeneration,
    hostId,
    nativeChatSessionId,
    onUnresolvedTerminalClick,
    onUnresolvedTerminalTap,
    structuredAttachments,
    router,
    scheduleDelayedAction,
    reportChatTapFailure,
    switchSessionTab,
    terminalCwdRef,
    worktreeId,
    worktreeName
  ])

  const handleFileTap = useCallback(
    (
      handle: string,
      candidates: readonly ParsedFileLinkLocation[],
      fallback?: TerminalFileTapFallback
    ) => {
      const current = optionsRef.current
      if (
        handle !== current.activeHandleRef.current ||
        !current.client ||
        candidates.length === 0
      ) {
        return
      }
      const activationSeq = ++activationSeqRef.current
      const tapStartedAtMs = Date.now()
      const sourceNavigationGeneration = current.getSendCompletionGeneration()
      const sourceTerminalInteractionGeneration = current.getTerminalInteractionGeneration?.()
      const sourceLiveInteractionGeneration = current.getLiveInteractionGeneration?.()
      const sourceAuthority = authorityRef.current.token()
      openMobileFileTap<T>({
        client: current.client,
        hostId: current.hostId,
        worktreeId: current.worktreeId,
        worktreeName: current.worktreeName,
        terminalHandle: handle,
        cwd: current.terminalCwdRef.current.get(handle) ?? null,
        candidates,
        pushPreviewRoute: (href) => routerRef.current.push(href),
        triggerOpenFeedback: triggerSelection,
        fetchSessionTabs: current.fetchSessionTabs,
        getSessionTabs: current.getSessionTabs,
        getActiveSessionTabId: current.getActiveSessionTabId,
        getActivationState: (activated) => ({
          activated,
          activationSeq,
          latestActivationSeq: activationSeqRef.current,
          sourceNavigationGeneration,
          activeNavigationGeneration: current.getSendCompletionGeneration(),
          sourceAuthorityCurrent: authorityRef.current.isCurrent(sourceAuthority),
          sourceTerminalHandle: handle,
          activeTerminalHandle: current.activeHandleRef.current,
          activeTabType: current.getActiveSessionTabType()
        }),
        switchSessionTab: current.switchSessionTab,
        scheduleDelayedAction: current.scheduleDelayedAction,
        onOpenFailed: (failure) => {
          const latest = optionsRef.current
          resolveTerminalFileTapFailure({
            failure,
            fallback,
            tapStartedAtMs,
            sourceTerminalInteractionGeneration,
            currentTerminalInteractionGeneration: latest.getTerminalInteractionGeneration?.(),
            sourceLiveInteractionGeneration,
            currentLiveInteractionGeneration: latest.getLiveInteractionGeneration?.(),
            onFallbackTap: () => latest.onUnresolvedTerminalTap?.(handle),
            onFallbackClick: (bytes) => latest.onUnresolvedTerminalClick?.(handle, bytes),
            onReportFailure: ({ message, pathText }) =>
              latest.reportChatTapFailure(
                message?.trim() ||
                  translate('files.markdownFileLink.openFailed', "Couldn't open {{path}}", {
                    path: pathText
                  })
              )
          })
        }
      })
    },
    []
  )

  const handleNativeChatFileTap = useCallback((pathText: string, cwd?: string) => {
    const current = optionsRef.current
    if (current.structuredAttachments && isChatAttachmentStorePath(pathText)) {
      ++activationSeqRef.current
      routerRef.current.push(
        createMobileFilePreviewHref({
          hostId: current.hostId,
          worktreeId: current.worktreeId,
          source: 'chatAttachment',
          absolutePath: pathText
        })
      )
      return
    }
    const sourceTerminalHandle = current.activeHandleRef.current
    const nativeChatSessionId = current.nativeChatSessionId
    const nativeChatTabId = current.getActiveSessionTabId()
    if (!current.client || (!sourceTerminalHandle && !(nativeChatSessionId && nativeChatTabId))) {
      return
    }
    const activationSeq = ++activationSeqRef.current
    const sourceNavigationGeneration = current.getSendCompletionGeneration()
    const sourceAuthority = authorityRef.current.token()
    openMobileNativeChatFileTap<T>({
      client: current.client,
      hostId: current.hostId,
      worktreeId: current.worktreeId,
      worktreeName: current.worktreeName,
      pathText,
      ...(cwd ? { cwd } : {}),
      nativeChatContext:
        nativeChatSessionId && nativeChatTabId
          ? { tabId: nativeChatTabId, sessionId: nativeChatSessionId }
          : null,
      pushPreviewRoute: (href) => routerRef.current.push(href),
      // Chat only: terminal output is full of bare directory paths, so a mis-tap there would jump workspaces.
      openWorkspace: (linkedWorktreeId) =>
        routerRef.current.push(
          hostStackRouteHref(
            mobileSessionRouteTarget({ hostId: current.hostId, worktreeId: linkedWorktreeId })
          )
        ),
      triggerOpenFeedback: triggerSelection,
      fetchSessionTabs: current.fetchSessionTabs,
      getSessionTabs: current.getSessionTabs,
      getActiveSessionTabId: current.getActiveSessionTabId,
      getActivationState: (activated) => ({
        activated,
        activationSeq,
        latestActivationSeq: activationSeqRef.current,
        sourceNavigationGeneration,
        activeNavigationGeneration: current.getSendCompletionGeneration(),
        sourceAuthorityCurrent: authorityRef.current.isCurrent(sourceAuthority),
        sourceTerminalHandle,
        activeTerminalHandle: current.activeHandleRef.current,
        sourceSessionTabId: nativeChatTabId,
        activeSessionTabId: current.getActiveSessionTabId(),
        activeTabType: current.getActiveSessionTabType()
      }),
      switchSessionTab: current.switchSessionTab,
      scheduleDelayedAction: current.scheduleDelayedAction,
      onOpenFailed: ({ message }) =>
        current.reportChatTapFailure(
          message?.trim() ||
            translate('files.markdownFileLink.openFailed', "Couldn't open {{path}}", {
              path: pathText
            })
        )
    })
  }, [])

  // Names the tapped link's file as handleNativeChatFileTap resolves it, for the phone's share sheet.
  const resolveNativeChatShareableFile = useCallback((pathText: string, cwd?: string) => {
    const current = optionsRef.current
    if (!current.client) {
      return Promise.reject(new Error('no host connection'))
    }
    const nativeChatSessionId = current.nativeChatSessionId
    const nativeChatTabId = current.getActiveSessionTabId()
    return resolveMobileNativeChatShareableFile({
      client: current.client,
      worktreeId: current.worktreeId,
      pathText,
      ...(cwd ? { cwd } : {}),
      nativeChatContext:
        nativeChatSessionId && nativeChatTabId
          ? { tabId: nativeChatTabId, sessionId: nativeChatSessionId }
          : null,
      structuredAttachments: current.structuredAttachments === true
    })
  }, [])

  return { handleFileTap, handleNativeChatFileTap, resolveNativeChatShareableFile }
}
