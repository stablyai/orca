import type { MobileSessionGroups } from './mobile-session-groups'
import { DEFAULT_TERMINAL_FONT_STYLE } from '../terminal/preferences/terminal-font-style'
import type { ToastContent } from '../components/feedback/toast-content'
import { useState, useRef, useMemo } from 'react'
import { useTerminalSplitLayout } from '../terminal/session/pane-layout/use-terminal-split-layout'
import { createLiveInputCapture } from '../terminal/session/input-controls/live-input-capture'
import { DEFAULT_LINK_OPEN_MODE, type MobileLinkOpenMode } from '../storage/preferences'
import type { TerminalKeyboardAvoidanceMetrics } from '../terminal/webview/terminal-webview-contract'
import {
  getDefaultTerminalAccessoryBuiltInIds,
  getVisibleTerminalAccessoryKeys
} from '../terminal/key-input/terminal-accessory-layout'
import type { CustomKey } from '../terminal/key-input/terminal-custom-keys'
import type { AppliedSnapshotMarker } from './tabs/session-tab-snapshot-gate'
import type { ClosingTerminalTab } from './tabs/closing-terminal-tab-handles'
import type { TerminalRowHandles } from '../terminal/session/pane-layout/mobile-terminal-pane-layout'
import type { PendingNewTab } from './tabs/pending-new-tab'
import { useWorktreeSessionTabsLoaded } from '../terminal/session/creation/use-initial-session-terminal-autocreate'
import { createMobileSessionCreateWarningState } from './tabs/mobile-session-create-warning-state'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { DiffNotesDelivery } from '../source-control/review/review-notes/mobile-review-comment-state'
import type {
  DirtyMarkdownDraft,
  FileDocState,
  MarkdownDocState
} from '../files/session-documents/session-document-state'
import type { MobileDisplayMode } from '../terminal/session/mobile-terminal-model'
import type { TerminalRecord as Terminal } from '../terminal/session/inventory/mobile-terminal-records'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import {
  mobileSessionHeaderMenuScopeKey,
  type MobileSessionHeaderMenuTarget
} from './mobile-header-menu-target'
import { createBotItemsPageSlot } from '../bots/items/bot-items-page-host'

export function useMobileSessionScreenState(scope: Pick<MobileSessionGroups, 'route'>) {
  const { worktreeId, initialCreateWarning } = scope.route
  const [botItemsPageSlot] = useState(createBotItemsPageSlot)
  const terminalSplitLayout = useTerminalSplitLayout()
  const [terminals, setTerminals] = useState<Terminal[]>([])
  const terminalsRef = useRef<Terminal[]>([])
  const [sessionTabs, setSessionTabs] = useState<MobileSessionTab[]>([])
  const sessionTabsRef = useRef<MobileSessionTab[]>([])
  const appliedSnapshotMarkerRef = useRef<AppliedSnapshotMarker>({ epoch: null, version: -1 })
  const appliedSessionTabsRevisionRef = useRef(0)
  const closedTabTombstonesRef = useRef<Map<string, number>>(new Map())
  const closingTerminalTabsRef = useRef(new Set<ClosingTerminalTab>())
  const terminalRowHandlesRef = useRef<TerminalRowHandles>(new Map())
  const [terminalsLoaded, setTerminalsLoaded] = useWorktreeSessionTabsLoaded(worktreeId)
  const [terminalTextScale, setTerminalTextScale] = useState(1)
  const [terminalFontStyle, setTerminalFontStyle] = useState(DEFAULT_TERMINAL_FONT_STYLE)
  const terminalTextScaleRevisionRef = useRef(0)
  const [linkOpenMode, setLinkOpenMode] = useState<MobileLinkOpenMode>(DEFAULT_LINK_OPEN_MODE)
  const [liveInputCapture] = useState(createLiveInputCapture)
  const [activeHandle, setActiveHandle] = useState<string | null>(null)
  const [coveredStreamRevision, setCoveredStreamRevision] = useState(0)
  const [activeSessionTabId, setActiveSessionTabId] = useState<string | null>(null)
  const activeSessionTabIdRef = useRef<string | null>(null)
  // Preserve an explicit phone tab pick while a host snapshot is transiently incomplete.
  const selectedSessionTabIdRef = useRef<string | null>(null)
  const tabSwitchSeqRef = useRef(0)
  const [markdownDocs, setMarkdownDocs] = useState<Map<string, MarkdownDocState>>(new Map())
  const markdownDocsRef = useRef<Map<string, MarkdownDocState>>(new Map())
  const [fileDocs, setFileDocs] = useState<Map<string, FileDocState>>(new Map())
  const [diffComments, setDiffComments] = useState<DiffComment[]>([])
  const diffCommentsRef = useRef<DiffComment[]>([])
  const [diffCommentBusy, setDiffCommentBusy] = useState(false)
  const [pendingDiffNotesDelivery, setPendingDiffNotesDelivery] =
    useState<DiffNotesDelivery | null>(null)
  const [creating, setCreating] = useState(false)
  // Use a synchronous create id lock to block same-tick double taps and prevent old launches from releasing newer locks.
  const creatingTerminalRef = useRef<string | null>(null)
  const [creatingBrowser, setCreatingBrowser] = useState<{
    pageId: string
    isLink: boolean
  } | null>(null)
  const [creatingMarkdown, setCreatingMarkdown] = useState(false)
  const [pendingTab, setPendingTab] = useState<PendingNewTab | null>(null)
  const [createError, setCreateError] = useState('')
  const [createWarningState, setCreateWarningState] = useState(() =>
    createMobileSessionCreateWarningState(initialCreateWarning)
  )
  const [showCreateTabDrawer, setShowCreateTabDrawer] = useState(false)
  const [showQuickCommands, setShowQuickCommands] = useState(false)
  const [headerMoreActionsTarget, setHeaderMoreActionsTarget] =
    useState<MobileSessionHeaderMenuTarget | null>(null)
  const [markdownPreviewTarget, setMarkdownPreviewTarget] =
    useState<MobileSessionHeaderMenuTarget | null>(null)
  if (
    markdownPreviewTarget &&
    (markdownPreviewTarget.tabId !== activeSessionTabId ||
      markdownPreviewTarget.scopeKey !==
        mobileSessionHeaderMenuScopeKey(scope.route.hostId, worktreeId))
  ) {
    setMarkdownPreviewTarget(null)
  }
  const [showTerminalLayout, setShowTerminalLayout] = useState(false)
  const [discardMarkdownTarget, setDiscardMarkdownTarget] = useState<Extract<
    MobileSessionTab,
    { type: 'markdown' }
  > | null>(null)
  const [leaveDrafts, setLeaveDrafts] = useState<DirtyMarkdownDraft[] | null>(null)
  const [renameTarget, setRenameTarget] = useState<MobileSessionRenameTarget | null>(null)
  const [customKeys, setCustomKeys] = useState<CustomKey[]>([])
  const [directionPadEnabled, setDirectionPadEnabled] = useState(true)
  const [smartRailEnabled, setSmartRailEnabled] = useState(true)
  const [toolbarItemIds, setToolbarItemIds] = useState<string[] | undefined>(undefined)
  const [visibleBuiltInIds, setVisibleBuiltInIds] = useState<string[]>(
    getDefaultTerminalAccessoryBuiltInIds
  )
  const [showCustomKeyModal, setShowCustomKeyModal] = useState(false)
  const [deleteKeyTarget, setDeleteKeyTarget] = useState<CustomKey | null>(null)
  const visibleBuiltInAccessoryKeys = useMemo(
    () => getVisibleTerminalAccessoryKeys(visibleBuiltInIds),
    [visibleBuiltInIds]
  )
  const [terminalModes, setTerminalModes] = useState<Map<string, MobileDisplayMode>>(new Map())
  const [terminalKeyboardMetrics, setTerminalKeyboardMetrics] = useState<
    Map<string, TerminalKeyboardAvoidanceMetrics>
  >(new Map())
  const [selectModeActive, setSelectModeActive] = useState(false)
  const [canPaste, setCanPaste] = useState(false)
  const [showDictationSetup, setShowDictationSetup] = useState(false)
  // Only known hold/toggle modes bind mic handlers; preserve unknown/absent host values as inert until setup resolves.
  const [dictationMode, setDictationMode] = useState<string | undefined>('toggle')
  const [dictationEnabled, setDictationEnabled] = useState(true)
  const [toast, setToast] = useState<ToastContent | null>(null)
  const toastHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  return {
    tabState: {
      sessionTabs,
      setSessionTabs,
      sessionTabsRef,
      appliedSnapshotMarkerRef,
      appliedSessionTabsRevisionRef,
      closedTabTombstonesRef,
      activeHandle,
      setActiveHandle,
      activeSessionTabId,
      setActiveSessionTabId,
      activeSessionTabIdRef,
      selectedSessionTabIdRef,
      tabSwitchSeqRef
    },
    terminalState: {
      terminals,
      setTerminals,
      terminalsRef,
      closingTerminalTabsRef,
      terminalRowHandlesRef,
      terminalsLoaded,
      setTerminalsLoaded,
      coveredStreamRevision,
      setCoveredStreamRevision,
      terminalModes,
      setTerminalModes,
      terminalKeyboardMetrics,
      setTerminalKeyboardMetrics,
      selectModeActive,
      setSelectModeActive,
      canPaste,
      setCanPaste
    },
    terminalPreferences: {
      ...terminalSplitLayout,
      terminalTextScale,
      setTerminalTextScale,
      terminalTextScaleRevisionRef,
      terminalFontStyle,
      setTerminalFontStyle,
      linkOpenMode,
      setLinkOpenMode
    },
    keyPreferences: {
      customKeys,
      setCustomKeys,
      directionPadEnabled,
      setDirectionPadEnabled,
      smartRailEnabled,
      setSmartRailEnabled,
      toolbarItemIds,
      setToolbarItemIds,
      visibleBuiltInIds,
      setVisibleBuiltInIds,
      showCustomKeyModal,
      setShowCustomKeyModal,
      deleteKeyTarget,
      setDeleteKeyTarget,
      visibleBuiltInAccessoryKeys
    },
    documents: {
      markdownDocs,
      setMarkdownDocs,
      markdownDocsRef,
      fileDocs,
      setFileDocs,
      discardMarkdownTarget,
      setDiscardMarkdownTarget,
      leaveDrafts,
      setLeaveDrafts
    },
    diffNotes: {
      diffComments,
      setDiffComments,
      diffCommentsRef,
      diffCommentBusy,
      setDiffCommentBusy,
      pendingDiffNotesDelivery,
      setPendingDiffNotesDelivery
    },
    creation: {
      creating,
      setCreating,
      creatingTerminalRef,
      creatingBrowser: creatingBrowser !== null,
      openingLinkPageId: creatingBrowser?.isLink ? creatingBrowser.pageId : null,
      setCreatingBrowser,
      creatingMarkdown,
      setCreatingMarkdown,
      pendingTab,
      setPendingTab,
      createError,
      setCreateError,
      createWarningState,
      setCreateWarningState
    },
    sheets: {
      showCreateTabDrawer,
      setShowCreateTabDrawer,
      showQuickCommands,
      setShowQuickCommands,
      headerMoreActionsTarget,
      setHeaderMoreActionsTarget,
      markdownPreviewTarget,
      setMarkdownPreviewTarget,
      showTerminalLayout,
      setShowTerminalLayout,
      renameTarget,
      setRenameTarget,
      botItemsPageSlot
    },
    dictationSettings: {
      showDictationSetup,
      setShowDictationSetup,
      dictationMode,
      setDictationMode,
      dictationEnabled,
      setDictationEnabled
    },
    toastState: {
      toast,
      setToast,
      toastHideTimerRef
    },
    liveInputDraft: {
      liveInputCapture,
      setLiveInputCapture: liveInputCapture.set
    }
  }
}

/** What the rename sheet names: a terminal, or a chat by its session. */
export type MobileSessionRenameTarget = Terminal | { sessionId: string; title: string }
