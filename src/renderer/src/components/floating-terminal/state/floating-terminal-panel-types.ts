import type { FloatingWorkspacePanelOwnedAction } from '@/lib/keyboard/floating-workspace-shortcut-policy'
import type {
  KeybindingActionId,
  PhysicalModifierToken
} from '../../../../../shared/keybindings/types'
import type { TerminalAgentTabShortcut } from '@/components/terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'

export type FloatingWorkspaceTourInteractionSnapshot = {
  wasPreviouslyInteracted?: boolean
  persisted?: Promise<void>
  recordFeatureInteractionForTour: boolean
}

export type FloatingTerminalPanelProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  tourInteractionSnapshot?: FloatingWorkspaceTourInteractionSnapshot | null | undefined
}

export type FloatingPanelShortcutInput = Partial<
  Pick<
    KeyboardEvent,
    'altKey' | 'code' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'
  >
> &
  Pick<KeyboardEvent, 'target'> & {
    altGraph?: boolean
    doubleTapModifier?: PhysicalModifierToken
    getModifierState?: (key: string) => boolean
  }

// 'deferred' leaves propagation intact for the terminal pane's split-close handler.
export type FloatingShortcutOutcome = 'handled' | 'deferred' | 'unmatched'

export type FloatingPanelShortcutResolution =
  | { kind: 'create'; action: Exclude<FloatingWorkspacePanelOwnedAction, 'tab.close'> }
  | { kind: 'close'; focusedFloatingTerminal: boolean }
  | { kind: 'agent'; shortcut: TerminalAgentTabShortcut }
  | { kind: 'index'; index: number }
  | { kind: 'chrome'; action: KeybindingActionId }
