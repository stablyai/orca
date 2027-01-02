import { windowOfSender } from '../../../../window/app-window-registry'
import type {
  WindowShortcutAction,
  WindowShortcutInput
} from '../../../../../shared/keybindings/window-shortcut-policy'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import { hasModifier } from '../../../../../shared/keybindings/parser'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser/site-settings/browser-page-zoom'
import { replayableShortcut } from '../../../../../shared/browser/guest-lifecycle/browser-page-command-target'
import { rendererWorkspaceShortcutGeneration } from '../../../../window/renderer-focus-mirror'
import {
  claimChordForPlugin,
  pluginBindsNonEditingChord
} from '../../../../plugins/commands/plugin-chord-claims'
import type { ResolveRenderer } from '../../browser-guest-renderer-target'
import { matchBrowserPageChord, type BrowserPageChord } from './browser-guest-page-chords'
import {
  matchesGuestTabShortcut,
  matchesGuestReboundWorktreeChord,
  matchesGuestRightSidebarPanelShortcut
} from './browser-guest-tab-shortcut'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '../../../../../shared/keybindings/text-input-shortcut-policy'

export type ShouldForwardDictationShortcut = () => boolean
export type IsMobileEmulatorEnabled = () => boolean
export type GuestShortcutInput = WindowShortcutInput & {
  isAutoRepeat?: boolean
  isComposing?: boolean
  altGraph?: boolean
  getModifierState?: (key: string) => boolean
}

export type GuestShortcutForwardContext = {
  browserTabId: string
  resolveRenderer: ResolveRenderer
  isLocalRenderer?: (renderer: Electron.WebContents) => boolean
  shouldForwardDictationShortcut?: ShouldForwardDictationShortcut
  isMobileEmulatorEnabled?: IsMobileEmulatorEnabled
  resolveWorktreeId?: (browserTabId: string) => string | null
  resolveWorkspaceId?: (browserTabId: string) => string | null
  forwardBrowserPageZoom: (event: Electron.Event, direction: BrowserPageZoomDirection) => void
  /** False for plugin frames: no address bar, history, find or page zoom, so zoom and the
   *  right sidebar chord go to Orca, and Close closes the active tab rather than a browser source. */
  browserPage?: boolean
  /** True for non-browser-page guests that still zoom themselves (e.g., workspace-doc previews). */
  ownsPageZoom?: boolean
}

type GuestKeyPress = {
  ctx: GuestShortcutForwardContext
  input: GuestShortcutInput
  action: WindowShortcutAction | null
  /** Whether the guest is a browser page, with its own address bar, history, find and zoom. */
  page: boolean
  keybindings: KeybindingOverrides | undefined
  pageChord: () => BrowserPageChord | null
}

/** Orca actions that only tell the renderer to act. */
const ACTION_CHANNELS: Partial<Record<WindowShortcutAction['type'], string>> = {
  // Why: Orca takes Mod+B over page shortcuts, as it does in terminals and editors.
  toggleLeftSidebar: 'ui:toggleLeftSidebar',
  toggleRightSidebar: 'ui:toggleRightSidebar',
  toggleWorktreePalette: 'ui:toggleWorktreePalette',
  toggleQuickOpen: 'ui:toggleQuickOpen',
  toggleQuickCommandsMenu: 'ui:toggleQuickCommandsMenu',
  openWorkspaceBoard: 'ui:openWorkspaceBoard',
  openTasks: 'ui:openTasks',
  toggleAgentDashboard: 'ui:toggleAgentDashboard',
  openSettings: 'ui:openSettings',
  dictationKeyDown: 'ui:dictationKeyDown'
}

/** Ctrl+Alt can be AltGr on Windows/Linux; leave those chords with the page. */
function mayBeAltGraph(input: GuestShortcutInput): boolean {
  return process.platform !== 'darwin' && hasModifier(input, 'control') && hasModifier(input, 'alt')
}

/** Non-primary guest chords stay on the page; primary app chords retain guest precedence. */
function usesPrimaryModifier(input: GuestShortcutInput): boolean {
  return process.platform === 'darwin'
    ? hasModifier(input, 'meta') || input.doubleTapModifier === 'Cmd'
    : hasModifier(input, 'control') || input.doubleTapModifier === 'Ctrl'
}

/** A page's right sidebar chord replays for plugin bindings, after the page and its grab shortcut get priority. */
function replaysRightSidebar({ input, action, page, keybindings, pageChord }: GuestKeyPress) {
  return (
    page &&
    action?.type === 'toggleRightSidebar' &&
    pageChord() === null &&
    !textInputOwnsComposition(input) &&
    !shortcutProducesText(input, process.platform) &&
    !keybindingMatchesAction('browser.grabElement', input, process.platform, keybindings)
  )
}

// Deselect only the workspace the key came from, even if selection changes before replay.
function workspaceDeselectSource({ ctx, input, page, keybindings, action }: GuestKeyPress) {
  if (
    !page ||
    action !== null ||
    keybindings?.['workspace.deselect'] === undefined ||
    textInputOwnsComposition(input) ||
    shortcutProducesText(input, process.platform) ||
    !keybindingMatchesAction('workspace.deselect', input, process.platform, keybindings) ||
    keybindingMatchesAction('browser.grabElement', input, process.platform, keybindings)
  ) {
    return undefined
  }
  const renderer = ctx.resolveRenderer(ctx.browserTabId)
  // Scoped windows have no landing page. Leave their keys (including repeats) with the guest.
  const kind = renderer && windowOfSender(renderer)?.kind
  if (kind !== 'main' && kind !== 'project') {
    return undefined
  }
  const generation = renderer && rendererWorkspaceShortcutGeneration(renderer)
  const worktreeId = ctx.resolveWorktreeId?.(ctx.browserTabId)
  return generation && worktreeId && worktreeId !== FLOATING_TERMINAL_WORKTREE_ID
    ? { browserPageId: ctx.browserTabId, worktreeId, generation }
    : undefined
}

/** A chord only a plugin binds replays too, unless the page may be typing, saving or picking an element with it. */
function replaysPluginChord({ input, action, keybindings }: GuestKeyPress): boolean {
  return (
    action === null &&
    !mayBeAltGraph(input) &&
    pluginBindsNonEditingChord(input, keybindings) &&
    !keybindingMatchesAction('editor.save', input, process.platform, keybindings) &&
    !keybindingMatchesAction('browser.grabElement', input, process.platform, keybindings)
  )
}

/** An IME composition keeps the key, as in the main window. */
function forwardsDictation({ ctx, input, action }: GuestKeyPress): boolean {
  return (
    action?.type === 'dictationKeyDown' &&
    !textInputOwnsComposition(input) &&
    ctx.shouldForwardDictationShortcut?.() === true
  )
}

/** Only a local renderer can show the plugins view. */
function opensPluginsView({ ctx, input, keybindings }: GuestKeyPress): boolean {
  if (
    mayBeAltGraph(input) ||
    !usesPrimaryModifier(input) ||
    textInputOwnsComposition(input) ||
    !keybindingMatchesAction('view.plugins', input, process.platform, keybindings, {
      context: 'app'
    })
  ) {
    return false
  }
  const renderer = ctx.resolveRenderer(ctx.browserTabId)
  return renderer !== null && ctx.isLocalRenderer?.(renderer) === true
}

/** The page keeps its own zoom, address bar and browser chords, and dictation nothing would receive. */
function pageKeepsAction(
  { ctx, page, pageChord }: GuestKeyPress,
  action: WindowShortcutAction,
  dictates: boolean
): boolean {
  return (
    (action.type === 'dictationKeyDown' && !dictates) ||
    (action.type === 'zoom' && (page || ctx.ownsPageZoom === true)) ||
    (action.type === 'toggleRightSidebar' && page) ||
    pageChord() !== null
  )
}

/** Sends the action the guest's key stands for; false when none does. */
function sendOrcaAction(
  press: GuestKeyPress,
  renderer: Electron.WebContents,
  isFloatingGuest: boolean,
  dictates: boolean
): boolean {
  const { input, action, page, keybindings, ctx } = press
  if (keybindingMatchesAction('tab.close', input, process.platform, keybindings)) {
    if (page) {
      // Guest focus may leave active-tab state stale in splits; close by source ID.
      renderer.send('ui:closeActiveTab', { sourceId: ctx.browserTabId })
    } else {
      renderer.send('ui:closeActiveTab')
    }
    return true
  }
  if (
    keybindingMatchesAction('sidebar.projects.toggleCollapse', input, process.platform, keybindings)
  ) {
    renderer.send('ui:toggleProjectsCollapse')
    return true
  }
  if (action?.type === 'forceReload') {
    renderer.reloadIgnoringCache()
    return true
  }
  if (action?.type === 'openNewWorkspace') {
    renderer.send('ui:openNewWorkspace', action.startInChat)
    return true
  }
  if (action?.type === 'jumpToWorktreeIndex' || action?.type === 'jumpToTabIndex') {
    if (isFloatingGuest) {
      renderer.send('ui:selectFloatingIndex', { index: action.index })
    } else {
      renderer.send(
        action.type === 'jumpToTabIndex' ? 'ui:jumpToTabIndex' : 'ui:jumpToWorktreeIndex',
        action.index
      )
    }
    return true
  }
  const workspaceSource = workspaceDeselectSource(press)
  if (workspaceSource) {
    renderer.send('ui:browserPageTabShortcut', { ...replayableShortcut(input), workspaceSource })
    return true
  }
  const channel = action && ACTION_CHANNELS[action.type]
  if (
    !channel ||
    (action.type === 'toggleRightSidebar' && page) ||
    (action.type === 'dictationKeyDown' && !dictates)
  ) {
    return false
  }
  renderer.send(channel)
  return true
}

export function forwardGuestShortcutInput(
  ctx: GuestShortcutForwardContext,
  event: Electron.Event,
  input: GuestShortcutInput,
  action: WindowShortcutAction | null,
  keybindings: KeybindingOverrides | undefined
): boolean {
  const { browserTabId, resolveRenderer } = ctx
  const page = ctx.browserPage !== false
  const workspaceId = () => ctx.resolveWorkspaceId?.(browserTabId) || undefined
  // Why lazy: held keys with no Orca action never pay for the page-chord match.
  let matchedChord: BrowserPageChord | null | undefined
  const pageChord = () => {
    if (matchedChord === undefined) {
      matchedChord = page
        ? matchBrowserPageChord(input, keybindings, () => workspaceId() !== undefined)
        : null
    }
    return matchedChord
  }
  const press: GuestKeyPress = { ctx, input, action, page, keybindings, pageChord }
  /** Suppresses the guest's own handling even if no renderer can be resolved. */
  const claimAndSend = (channel: string, ...args: unknown[]): true => {
    event.preventDefault()
    resolveRenderer(browserTabId)?.send(channel, ...args)
    return true
  }

  const replaysSidebar = replaysRightSidebar(press)
  const dictates = forwardsDictation(press)
  const opensPlugins = opensPluginsView(press)
  // Why: replay into the renderer's own shortcut owners so a page answers these chords exactly as the rest of Orca does.
  const replaysInRenderer = () =>
    replaysSidebar ||
    opensPlugins ||
    (!page &&
      !mayBeAltGraph(input) &&
      matchesGuestRightSidebarPanelShortcut(input, process.platform, keybindings)) ||
    matchesGuestTabShortcut(
      input,
      process.platform,
      keybindings,
      ctx.isMobileEmulatorEnabled?.() ?? true
    ) ||
    matchesGuestReboundWorktreeChord(input, process.platform, keybindings) ||
    replaysPluginChord(press)

  // Why: a key Orca takes from the page as its own action runs a plugin bound to it instead, as in Orca's own UI.
  if (
    action !== null &&
    !pageKeepsAction(press, action, dictates) &&
    !mayBeAltGraph(input) &&
    claimChordForPlugin({
      action,
      input,
      keybindings,
      matchOptions: { context: 'app' },
      isAutoRepeat: Boolean(input.isAutoRepeat),
      target: resolveRenderer(browserTabId)
    })
  ) {
    event.preventDefault()
    return true
  }
  if (action?.type === 'zoom') {
    if (!page && !ctx.ownsPageZoom) {
      // Why: a plugin frame has no page zoom; Orca zooms what it would with focus outside a pane.
      return claimAndSend('terminal:zoom', action.direction)
    }
    ctx.forwardBrowserPageZoom(event, action.direction)
    return true
  }
  if (input.isAutoRepeat) {
    // Why: Orca claims a held chord on every repeat but acts once, so repeats never reach the page.
    const claimsRepeat =
      dictates ||
      action?.type === 'toggleLeftSidebar' ||
      action?.type === 'openNewWorkspace' ||
      replaysInRenderer() ||
      !!workspaceDeselectSource(press)
    if (claimsRepeat) {
      event.preventDefault()
    }
    return claimsRepeat
  }
  if (action?.type === 'worktreeHistoryNavigate') {
    return claimAndSend('ui:worktreeHistoryNavigate', action.direction)
  }
  if (action?.type === 'toggleFloatingTerminal') {
    return claimAndSend('ui:toggleFloatingTerminal')
  }
  if (keybindingMatchesAction('tab.previousRecent', input, process.platform, keybindings)) {
    return claimAndSend('ui:switchRecentTab')
  }

  const renderer = resolveRenderer(browserTabId)
  if (!renderer) {
    return false
  }
  // Route floating guests to their own workspace for tab-number shortcuts.
  const isFloatingGuest = ctx.resolveWorktreeId?.(browserTabId) === FLOATING_TERMINAL_WORKTREE_ID
  const chord = pageChord()
  if (chord) {
    chord.send(renderer, browserTabId, workspaceId)
  } else if (!sendOrcaAction(press, renderer, isFloatingGuest, dictates)) {
    if (action?.type === 'dictationKeyDown' || !replaysInRenderer()) {
      return false
    }
    renderer.send('ui:browserPageTabShortcut', replayableShortcut(input))
  }
  // Prevent the guest from also handling the forwarded chord.
  event.preventDefault()
  return true
}
