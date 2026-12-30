import type { IDisposable } from '@xterm/xterm'
import { TERMINAL_KITTY_SHIFT_ENTER_INPUT } from '../../../../../../shared/terminal/protocol/input-modes/terminal-modified-enter-encoding'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { PaneCwdMap } from '../../layout/split/resolve-split-cwd'
import type { MacOptionAsAlt } from './terminal-option-shortcut-policy'
import type {
  KeybindingOverrides,
  KeybindingPlatform,
  TerminalShortcutPolicy
} from '../../../../../../shared/keybindings/types'
import type { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { getLayoutCharacterForCode } from '@/lib/keyboard-layout/layout-base-character'
import { createOptionKeyLocationTracker } from '@/lib/keyboard-layout/option-key-location-state'
import { createTerminalOptionKittyReleaseTracker } from './terminal-option-kitty-release'
import {
  createTerminalImeDeferredNewlineSender,
  createTerminalImeModifiedEnterChordOwner,
  getTerminalImeModifiedEnterKind
} from '../ime/terminal-ime-deferred-newline'
import { createTerminalImeDeferredChordSender } from '../ime/terminal-ime-deferred-chord'
import {
  sendCapturedTerminalInput,
  requestCapturedTerminalReconfirmation,
  type TerminalCapturedInputBinding
} from '../paste/terminal-captured-input-dispatch'
import { recordTerminalUserInputForLeaf } from '../terminal-input-activity'
import { useAppStore } from '@/store/index'
import { readLiveRuntimePaneTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { resolveWindowsShiftEnterEncodingForPane } from './terminal-windows-shift-enter'
import { hasCtrlEnterCsiUAuthorityForPane } from './terminal-ctrl-enter'
import { hasCtrlMCsiUAuthorityForPane } from './terminal-ctrl-m'
import { resolveKittyCmdArrowEncodingForPane } from './terminal-command-arrow'
import { resolveCtrlDeleteEncodingForPane } from './terminal-ctrl-delete'
import { titleHasExplicitAgentIdentity } from '../../titles/title-agent-identity'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTerminalInputHostPlatform } from '../terminal-input-host-platform'
import {
  isTerminalPaneLocalWindowsConpty,
  isTerminalPaneWindowsCmdPrompt
} from '../../host-state/terminal-pane-local-windows-conpty'
import { keyboardEventBelongsToScope } from './terminal-keyboard-scope'
import { isEditableTarget } from './terminal-keyboard-shortcut-matching'
import { resolveTerminalShortcutAction as resolveTerminalKeyboardShortcutAction } from './terminal-shortcut-policy'
import { createTerminalNativeOnlyShortcutTracker } from './terminal-native-only-shortcut'

type RuntimeOptions = {
  tabId: string
  worktreeId: string
  isMac: boolean
  isWindows: boolean
  shortcutPlatform: KeybindingPlatform
  keyboardScopeRef: React.RefObject<HTMLElement | null>
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  panePtyBindingsRef: React.RefObject<Map<number, IDisposable>>
  paneCwdRef: React.RefObject<PaneCwdMap>
  fallbackCwd: string
  macOptionAsAltRef: React.RefObject<MacOptionAsAlt>
  paneKittyKeyboardModesRef?: React.RefObject<Map<number, TerminalKittyKeyboardModeTracker>>
  keybindings?: KeybindingOverrides
  terminalShortcutPolicy: TerminalShortcutPolicy
}

export function createTerminalKeyboardRuntime(options: RuntimeOptions) {
  const {
    tabId,
    worktreeId,
    isMac,
    isWindows,
    shortcutPlatform,
    keyboardScopeRef,
    managerRef,
    paneTransportsRef,
    panePtyBindingsRef,
    paneCwdRef,
    fallbackCwd,
    macOptionAsAltRef,
    paneKittyKeyboardModesRef,
    keybindings,
    terminalShortcutPolicy
  } = options
  const optionKeyLocations = createOptionKeyLocationTracker()
  const optionKittyReleases = createTerminalOptionKittyReleaseTracker()
  const heldImeEnterModifiers = new Set<'shift' | 'ctrl'>()
  const terminalImeEnterModifierKeydowns = new Set<'shift' | 'ctrl'>()
  const nativeOnlyShortcutTracker = createTerminalNativeOnlyShortcutTracker()
  const deferredNewlineSender = createTerminalImeDeferredNewlineSender()
  const deferredChordSender = createTerminalImeDeferredChordSender()
  const modifiedEnterChordOwner = createTerminalImeModifiedEnterChordOwner()
  const observedEnterKeydownTimeStamps = new Map<string, number[]>()

  const reconcileHeldImeEnterModifiers = (event: KeyboardEvent, preserve = false): void => {
    for (const [kind, pressed] of [
      ['shift', event.getModifierState('Shift')],
      ['ctrl', event.getModifierState('Control')]
    ] as const) {
      const belongs =
        preserve &&
        modifiedEnterChordOwner.absorb({ kind, code: event.code, timeStamp: event.timeStamp })
      if (!pressed && !belongs && heldImeEnterModifiers.delete(kind)) {
        modifiedEnterChordOwner.release({ kind, code: event.code, timeStamp: event.timeStamp })
      }
    }
  }
  const getImeEnterModifier = (event: KeyboardEvent) => {
    const kind = getTerminalImeModifiedEnterKind(event)
    if (kind || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return kind
    }
    return heldImeEnterModifiers.size === 1
      ? (heldImeEnterModifiers.values().next().value ?? null)
      : null
  }
  const getModifiedEnterChord = (event: KeyboardEvent) => {
    const kind = getImeEnterModifier(event)
    return kind ? { kind, code: event.code, timeStamp: event.timeStamp } : null
  }
  const getActivePane = () =>
    managerRef.current?.getActivePane() ?? managerRef.current?.getPanes()[0]
  const onModifierDown = (event: KeyboardEvent): void => {
    reconcileHeldImeEnterModifiers(event, event.key === 'Enter' && event.keyCode === 13)
    optionKeyLocations.keyDown(event)
    if (isWindows && (event.key === 'Shift' || event.key === 'Control')) {
      const scope = keyboardScopeRef.current
      const pane = getActivePane()
      if (
        pane &&
        (!scope || keyboardEventBelongsToScope(event, scope)) &&
        !isEditableTarget(event.target)
      ) {
        const kind = event.key === 'Shift' ? 'shift' : 'ctrl'
        heldImeEnterModifiers.add(kind)
        terminalImeEnterModifierKeydowns.add(kind)
      }
    }
  }
  const getConptyArgs = (pane: NonNullable<ReturnType<typeof getActivePane>>) => ({
    isWindows,
    userAgent: navigator.userAgent,
    state: useAppStore.getState(),
    worktreeId,
    tabId,
    paneId: pane.id,
    paneCwd: paneCwdRef.current,
    fallbackCwd,
    transport: paneTransportsRef.current.get(pane.id) ?? null
  })
  const isLocalWindowsConptyPane = (): boolean => {
    const pane = getActivePane()
    return pane ? isTerminalPaneLocalWindowsConpty(getConptyArgs(pane)) : false
  }
  const isActivePaneWindowsTerminalHost = (): boolean => {
    const pane = getActivePane()
    return (
      resolveTerminalInputHostPlatform({
        clientPlatform: shortcutPlatform,
        state: useAppStore.getState(),
        statuses: readRuntimeStatuses(),
        worktreeId,
        transport: pane ? (paneTransportsRef.current.get(pane.id) ?? null) : null
      }) === 'win32'
    )
  }
  const isWindowsCmdPromptPane = (): boolean => {
    const pane = getActivePane()
    return pane
      ? isTerminalPaneWindowsCmdPrompt({
          ...getConptyArgs(pane),
          paneKey: makePaneKey(tabId, pane.leafId),
          isAlternateBuffer: pane.terminal.buffer.active.type === 'alternate',
          isWindowsTerminalHost: isActivePaneWindowsTerminalHost()
        })
      : false
  }
  const getPaneConptyContext = () => {
    const pane = getActivePane()
    if (!pane) {
      return null
    }
    const state = useAppStore.getState()
    return {
      state,
      paneKey: makePaneKey(tabId, pane.leafId),
      title: isLocalWindowsConptyPane()
        ? readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, tabId, pane.id)
        : undefined
    }
  }
  const getActivePaneWindowsShiftEnterEncoding = () => {
    const ctx = getPaneConptyContext()
    return ctx
      ? resolveWindowsShiftEnterEncodingForPane(ctx.state, ctx.paneKey, ctx.title)
      : ('alt-enter' as const)
  }
  const getKittyKeyboardFlagsActivePane = (): number =>
    paneKittyKeyboardModesRef?.current.get(getActivePane()?.id ?? -1)?.flags ?? 0
  const getModifyOtherKeysActivePane = (): number =>
    paneKittyKeyboardModesRef?.current.get(getActivePane()?.id ?? -1)?.modifyOtherKeys ?? 0
  const hasActivePaneCtrlEnterCsiUAuthority = (): boolean => {
    const ctx = getPaneConptyContext()
    return ctx ? hasCtrlEnterCsiUAuthorityForPane(ctx.state, ctx.paneKey, ctx.title) : false
  }
  const isActivePaneNonAgentFullScreen = (): boolean => {
    const pane = getActivePane()
    if (pane?.terminal.buffer.active.type !== 'alternate') {
      return false
    }
    const state = useAppStore.getState()
    const paneKey = makePaneKey(tabId, pane.leafId)
    const foreground = state.paneForegroundAgentByPaneKey[paneKey]
    if (foreground?.agent && !foreground.shellForeground) {
      return false
    }
    const hookRow = state.agentStatusByPaneKey.get(paneKey)
    if (hookRow && hookRow.state !== 'done') {
      return false
    }
    if (isTuiAgent(state.agentLaunchConfigByPaneKey[paneKey]?.identity?.agentType)) {
      return false
    }
    return !titleHasExplicitAgentIdentity(
      readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, tabId, pane.id) ?? ''
    )
  }
  const resolveShortcutEvent = (
    event: Parameters<typeof resolveTerminalKeyboardShortcutAction>[0]
  ) =>
    resolveTerminalKeyboardShortcutAction(event, {
      isMac,
      macOptionAsAlt: macOptionAsAltRef.current,
      optionKeyLocations: optionKeyLocations.get(),
      isWindows,
      keybindings,
      isLocalWindowsConptyPane,
      getKittyKeyboardFlagsActivePane,
      layoutCharacterForCode: getLayoutCharacterForCode,
      getWindowsShiftEnterEncoding: getActivePaneWindowsShiftEnterEncoding,
      isWindowsTerminalHost: isActivePaneWindowsTerminalHost,
      terminalShortcutPolicy,
      hasCtrlEnterCsiUAuthority: hasActivePaneCtrlEnterCsiUAuthority,
      hasCtrlMCsiUAuthority: () =>
        hasCtrlMCsiUAuthorityForPane(useAppStore.getState(), tabId, getActivePane()),
      getModifyOtherKeysActivePane,
      isActivePaneNonAgentFullScreen,
      isWindowsCmdPromptPane,
      getActivePaneCtrlDeleteEncoding: () =>
        resolveCtrlDeleteEncodingForPane(useAppStore.getState(), tabId, getActivePane()),
      getActivePaneKittyCmdArrowEncoding: () =>
        resolveKittyCmdArrowEncodingForPane(useAppStore.getState(), tabId, getActivePane())
    })
  const createCapturedInputSender = (pane: { id: number; leafId: string }, data: string) => {
    const capturedTransport = paneTransportsRef.current.get(pane.id)
    const capturedPtyId = capturedTransport?.getPtyId() ?? null
    const capturedBinding = panePtyBindingsRef.current.get(pane.id) as
      | (IDisposable & TerminalCapturedInputBinding)
      | undefined
    return (overrideData = data) => {
      const currentManager = managerRef.current
      const sent = sendCapturedTerminalInput({
        targetPaneMounted:
          currentManager
            ?.getPanes()
            .some((candidate) => candidate.id === pane.id && candidate.leafId === pane.leafId) ===
          true,
        currentTransport: paneTransportsRef.current.get(pane.id),
        capturedTransport,
        capturedPtyId,
        data: overrideData,
        onAccepted: () => {
          if (panePtyBindingsRef.current.get(pane.id) === capturedBinding) {
            capturedBinding?.markShortcutTerminalInputSent?.()
          }
        }
      })
      if (sent) {
        recordTerminalUserInputForLeaf(tabId, pane.leafId)
        if (overrideData === TERMINAL_KITTY_SHIFT_ENTER_INPUT) {
          requestCapturedTerminalReconfirmation(
            panePtyBindingsRef.current.get(pane.id),
            capturedBinding
          )
        }
      }
    }
  }
  return {
    optionKeyLocations,
    optionKittyReleases,
    heldImeEnterModifiers,
    terminalImeEnterModifierKeydowns,
    nativeOnlyShortcutTracker,
    deferredNewlineSender,
    deferredChordSender,
    modifiedEnterChordOwner,
    observedEnterKeydownTimeStamps,
    reconcileHeldImeEnterModifiers,
    getImeEnterModifier,
    getModifiedEnterChord,
    onModifierDown,
    resolveShortcutEvent,
    createCapturedInputSender
  }
}
