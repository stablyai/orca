import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { registerAppHttpLinkStateAccessor } from '@/lib/browser/navigation/app-http-link-open'
import {
  registerHttpLinkStoreAccessor,
  registerWorkspaceHttpLinkBrowserOpener
} from '@/lib/browser/navigation/http-link-routing'
import type { NativeChatMarkdownImageOwner } from '@/components/native-chat/media/images/native-chat-markdown-image-owner'
import {
  resolveBotItemLinkedImageAction,
  runBotItemLinkedImageInteraction,
  type BotItemLinkedImageClickEvent,
  type BotItemLinkedImageGestureEvent
} from './bot-item-linked-image-action'

const BOT_WORKTREE_ID = 'folder:fw-bot-source'
const ACTIVE_OTHER_WORKTREE_ID = 'folder:fw-active-other'
const LINK_URL = 'https://example.com/report'

const BOT_OWNER: NativeChatMarkdownImageOwner = {
  fileLinkContext: {
    worktreeId: BOT_WORKTREE_ID,
    worktreePath: '/bots/source',
    runtimeEnvironmentId: null,
    sourceTabId: 'tab-bot'
  },
  runtimeContext: {
    worktreeId: BOT_WORKTREE_ID,
    worktreePath: '/bots/source',
    target: { kind: 'local' }
  },
  isVisible: true
}

function makeGesture(
  overrides: Partial<BotItemLinkedImageGestureEvent> = {}
): BotItemLinkedImageGestureEvent {
  return {
    button: 0,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...overrides
  }
}

function makeDomEvent(
  overrides: Partial<BotItemLinkedImageGestureEvent> = {}
): BotItemLinkedImageClickEvent {
  return {
    ...makeGesture(overrides),
    detail: 1,
    clientX: 24,
    clientY: 48,
    currentTarget: {
      isConnected: false,
      focus: vi.fn(),
      getBoundingClientRect: () => DOMRect.fromRect({ x: 10, y: 20, width: 60, height: 18 })
    },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  }
}

const initialState = useAppStore.getState()
const openUrlMock = vi.fn(async () => undefined)
const openWorkspaceBrowserMock = vi.fn(async () => 'page-1')

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Orca' })
  vi.stubGlobal('window', {
    ...globalThis.window,
    api: { shell: { openUrl: openUrlMock } }
  })
  useAppStore.setState({
    ...initialState,
    activeWorktreeId: ACTIVE_OTHER_WORKTREE_ID,
    settings: createGlobalSettingsFixture({
      openLinksInApp: true,
      openLinksInAppModifierInverts: false,
      terminalLinkClickBehavior: 'actions'
    }),
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'fw-bot-source', name: 'Bot Source', folderPath: '/bots/source' }),
      makeFolderWorkspace({
        id: 'fw-active-other',
        name: 'Other Workspace',
        folderPath: '/work/other'
      })
    ]
  })
  registerAppHttpLinkStateAccessor(() => useAppStore.getState())
  registerHttpLinkStoreAccessor(() => useAppStore.getState())
  registerWorkspaceHttpLinkBrowserOpener(openWorkspaceBrowserMock)
})

afterEach(() => {
  registerWorkspaceHttpLinkBrowserOpener(null)
  vi.unstubAllGlobals()
  useAppStore.setState(initialState)
})

describe('bot-item linked image click and fallback routing', () => {
  it('routes linked chip clicks through onLinkClick and honors plain-click settings when absent', () => {
    const state = useAppStore.getState()

    // With onLinkClick wired, plain chip clicks delegate so actions/none/open preferences apply.
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'chip',
        interaction: 'click',
        event: makeGesture(),
        hasOnLinkClick: true,
        hasLinkActionHost: true,
        owner: BOT_OWNER,
        state
      })
    ).toEqual({ kind: 'delegate-link-click', href: LINK_URL })

    // Plain clicks on an inline tile stay untouched so the image lightbox opens.
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'tile',
        interaction: 'click',
        event: makeGesture(),
        hasOnLinkClick: true,
        hasLinkActionHost: true,
        owner: BOT_OWNER,
        state
      })
    ).toEqual({ kind: 'ignore' })

    // Without onLinkClick, plain chip clicks still honor terminalLinkClickBehavior ('none' vs 'actions' vs 'open').
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        openLinksInApp: true,
        openLinksInAppModifierInverts: false,
        terminalLinkClickBehavior: 'none'
      })
    })
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'chip',
        interaction: 'click',
        event: makeGesture(),
        hasOnLinkClick: false,
        hasLinkActionHost: true,
        owner: BOT_OWNER,
        state: useAppStore.getState()
      })
    ).toEqual({ kind: 'ignore' })

    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        openLinksInApp: true,
        openLinksInAppModifierInverts: false,
        terminalLinkClickBehavior: 'actions'
      })
    })
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'chip',
        interaction: 'click',
        event: makeGesture(),
        hasOnLinkClick: false,
        hasLinkActionHost: true,
        owner: BOT_OWNER,
        state: useAppStore.getState()
      })
    ).toMatchObject({
      kind: 'request-web-actions',
      url: LINK_URL,
      worktreeId: BOT_WORKTREE_ID,
      destinations: { primary: 'orca', alternate: 'system' }
    })

    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        openLinksInApp: true,
        openLinksInAppModifierInverts: false,
        terminalLinkClickBehavior: 'open'
      })
    })
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'chip',
        interaction: 'click',
        event: makeGesture(),
        hasOnLinkClick: false,
        hasLinkActionHost: true,
        owner: BOT_OWNER,
        state: useAppStore.getState()
      })
    ).toMatchObject({
      kind: 'open-native-chat-web',
      url: LINK_URL,
      destination: 'orca'
    })
  })

  it('preserves Shift modifier routing for Ctrl+Shift clicks and Shift+middle-clicks', () => {
    // Orca Browser default: unshifted opens Orca, Shift selects System Browser.
    const unshiftedMiddle = resolveBotItemLinkedImageAction({
      href: LINK_URL,
      surface: 'tile',
      interaction: 'auxclick',
      event: makeGesture({ button: 1 }),
      hasOnLinkClick: true,
      hasLinkActionHost: true,
      owner: BOT_OWNER,
      state: useAppStore.getState()
    })
    expect(unshiftedMiddle).toMatchObject({
      kind: 'open-native-chat-web',
      url: LINK_URL,
      destination: 'orca'
    })

    const shiftedMiddle = resolveBotItemLinkedImageAction({
      href: LINK_URL,
      surface: 'tile',
      interaction: 'auxclick',
      event: makeGesture({ button: 1, shiftKey: true }),
      hasOnLinkClick: true,
      hasLinkActionHost: true,
      owner: BOT_OWNER,
      state: useAppStore.getState()
    })
    expect(shiftedMiddle).toMatchObject({
      kind: 'open-native-chat-web',
      url: LINK_URL,
      destination: 'system'
    })

    const ctrlShiftTileWithoutHandler = resolveBotItemLinkedImageAction({
      href: LINK_URL,
      surface: 'tile',
      interaction: 'click',
      event: makeGesture({ ctrlKey: true, shiftKey: true }),
      hasOnLinkClick: false,
      hasLinkActionHost: false,
      owner: BOT_OWNER,
      state: useAppStore.getState()
    })
    expect(ctrlShiftTileWithoutHandler).toMatchObject({
      kind: 'open-native-chat-web',
      url: LINK_URL,
      destination: 'system'
    })

    // With onLinkClick present, Ctrl+Shift on a tile delegates so handleNativeChatWebLink applies Shift.
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'tile',
        interaction: 'click',
        event: makeGesture({ ctrlKey: true, shiftKey: true }),
        hasOnLinkClick: true,
        hasLinkActionHost: true,
        owner: BOT_OWNER,
        state: useAppStore.getState()
      })
    ).toEqual({ kind: 'delegate-link-click', href: LINK_URL })

    // System Browser default with modifier inversion enabled: Shift+middle-click inverts to Orca.
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        openLinksInApp: false,
        openLinksInAppModifierInverts: true,
        terminalLinkClickBehavior: 'actions'
      })
    })
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'chip',
        interaction: 'auxclick',
        event: makeGesture({ button: 1, shiftKey: true }),
        hasOnLinkClick: true,
        hasLinkActionHost: true,
        owner: BOT_OWNER,
        state: useAppStore.getState()
      })
    ).toMatchObject({
      kind: 'open-native-chat-web',
      url: LINK_URL,
      destination: 'orca'
    })
  })

  it('uses the Bot Item source workspace when fileLinkContext is missing and falls back to system browser without hijacking activeWorktreeId', () => {
    const runtimeOnlyOwner: NativeChatMarkdownImageOwner = {
      fileLinkContext: null,
      runtimeContext: {
        worktreeId: BOT_WORKTREE_ID,
        worktreePath: '/bots/source',
        target: { kind: 'local' }
      },
      isVisible: true
    }

    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'tile',
        interaction: 'click',
        event: makeGesture({ ctrlKey: true, shiftKey: true }),
        hasOnLinkClick: false,
        hasLinkActionHost: false,
        owner: runtimeOnlyOwner,
        state: useAppStore.getState()
      })
    ).toEqual({
      kind: 'open-app-http',
      url: LINK_URL,
      worktreeId: BOT_WORKTREE_ID,
      shiftKey: true
    })

    // End-to-end: runtime-only fallback opens in the Bot Item's own workspace (not activeWorktreeId)
    // when unshifted, and opens the system browser when Shift is held.
    runBotItemLinkedImageInteraction({
      href: LINK_URL,
      surface: 'tile',
      interaction: 'auxclick',
      event: makeDomEvent({ button: 1 }),
      onLinkClick: undefined,
      linkActionHost: null,
      owner: runtimeOnlyOwner
    })
    expect(openWorkspaceBrowserMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: BOT_WORKTREE_ID, url: LINK_URL })
    )
    expect(openUrlMock).not.toHaveBeenCalled()

    vi.clearAllMocks()
    runBotItemLinkedImageInteraction({
      href: LINK_URL,
      surface: 'tile',
      interaction: 'auxclick',
      event: makeDomEvent({ button: 1, shiftKey: true }),
      onLinkClick: undefined,
      linkActionHost: null,
      owner: runtimeOnlyOwner
    })
    expect(openWorkspaceBrowserMock).not.toHaveBeenCalled()
    expect(openUrlMock).toHaveBeenCalledWith(LINK_URL)

    vi.clearAllMocks()

    // When no source workspace is available, fall back strictly to the system browser and never
    // route into the unrelated active workspace's managed/remote browser.
    expect(
      resolveBotItemLinkedImageAction({
        href: LINK_URL,
        surface: 'tile',
        interaction: 'auxclick',
        event: makeGesture({ button: 1 }),
        hasOnLinkClick: false,
        hasLinkActionHost: false,
        owner: null,
        state: useAppStore.getState()
      })
    ).toEqual({
      kind: 'open-system-http',
      url: LINK_URL
    })

    const onLinkOpened = vi.fn()
    runBotItemLinkedImageInteraction({
      href: LINK_URL,
      surface: 'tile',
      interaction: 'click',
      event: makeDomEvent({ ctrlKey: true }),
      onLinkClick: undefined,
      linkActionHost: null,
      owner: null,
      onLinkOpened
    })

    expect(openWorkspaceBrowserMock).not.toHaveBeenCalled()
    expect(openUrlMock).toHaveBeenCalledWith(LINK_URL)
    expect(onLinkOpened).toHaveBeenCalledTimes(1)
  })
})
