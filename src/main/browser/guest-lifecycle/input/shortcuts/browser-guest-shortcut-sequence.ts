import { KEYBINDING_DEFINITIONS } from '#shared/keybindings/definitions'
import {
  FLOATING_UNSUPPORTED_TAB_ACTIONS,
  WINDOW_SEQUENCE_ACTION_IDS,
  WORKSPACE_TAB_SEQUENCE_ACTIONS
} from '#shared/keybindings/sequence-actions'
import {
  collectActiveKeybindingSequences,
  KeybindingSequenceMatcher,
  type KeybindingSequenceEntry,
  type KeybindingSequencePendingSnapshot
} from '#shared/keybindings/sequence-matcher'
import {
  shortcutProducesText,
  textInputOwnsComposition,
  type TextShortcutInput
} from '#shared/keybindings/text-input-shortcut-policy'
import type { KeybindingActionId, KeybindingOverrides } from '#shared/keybindings/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { GuestShortcutForwardContext } from './browser-guest-shortcut-dispatch'
import { RIGHT_SIDEBAR_PANEL_ACTIONS } from './browser-guest-tab-shortcut'

const guestDefinitions = KEYBINDING_DEFINITIONS.filter(
  ({ id, scope }) =>
    (WINDOW_SEQUENCE_ACTION_IDS.has(id) && id !== 'tab.rename') ||
    (scope === 'tabs' && WORKSPACE_TAB_SEQUENCE_ACTIONS.has(id))
)

type GuestSequenceContext = Omit<GuestShortcutForwardContext, 'forwardBrowserPageZoom'>

function isAvailable(ctx: GuestSequenceContext, id: KeybindingActionId): boolean {
  if (id === 'floatingTerminal.toggle' || id === 'floatingWorkspace.maximize') {
    return ctx.getFloatingWorkspaceShortcutsActive?.() === true
  }
  if (id === 'voice.dictation') {
    return ctx.shouldForwardDictationShortcut?.() === true
  }
  if (id === 'view.plugins') {
    const renderer = ctx.resolveRenderer(ctx.browserTabId)
    return !!renderer && ctx.isLocalRenderer?.(renderer) === true
  }
  if (id === 'tab.newSimulator' && ctx.isMobileEmulatorEnabled?.() === false) {
    return false
  }
  if (
    FLOATING_UNSUPPORTED_TAB_ACTIONS.has(id) &&
    ctx.resolveWorktreeId?.(ctx.browserTabId) === FLOATING_TERMINAL_WORKTREE_ID
  ) {
    return false
  }
  return ctx.browserPage === false || !RIGHT_SIDEBAR_PANEL_ACTIONS.includes(id)
}

let nextToken = 0

/** Each visible prefix owns its hint replies, even across consecutive sequences in the same page. */
export class GuestShortcutSequence {
  private readonly matcher = new KeybindingSequenceMatcher()
  private overrides?: KeybindingOverrides
  private entries: KeybindingSequenceEntry[] = []
  private pending: {
    token: number
    snapshot: KeybindingSequencePendingSnapshot
    overrides: KeybindingOverrides | undefined
  } | null = null

  constructor(private readonly platform: NodeJS.Platform) {}

  reset() {
    const pending = this.pending
    this.pending = null
    this.matcher.reset()
    return pending && { type: 'clear' as const, token: pending.token }
  }

  resolveHint(ctx: GuestSequenceContext, token: number, actionId?: KeybindingActionId) {
    const pending = this.pending
    if (!pending || pending.token !== token) {
      return { type: 'pass' } as const
    }
    if (
      !actionId ||
      !pending.snapshot.hints.some((hint) => hint.kind === 'action' && hint.actionId === actionId)
    ) {
      return { type: 'cancelled' } as const
    }
    const original = pending.overrides?.[actionId]
    const current = ctx.getKeybindings?.()?.[actionId]
    if (
      original?.length !== current?.length ||
      original?.some((binding, index) => binding !== current?.[index]) ||
      !isAvailable(ctx, actionId)
    ) {
      return { type: 'cancelled' } as const
    }
    return { type: 'matched', actionId } as const
  }

  step(
    ctx: GuestSequenceContext,
    input: TextShortcutInput & { isAutoRepeat?: boolean },
    overrides: KeybindingOverrides | undefined
  ) {
    // Parse each published binding map once, but recheck feature gates on every step.
    if (this.overrides !== overrides) {
      this.overrides = overrides
      this.entries = collectActiveKeybindingSequences({
        platform: this.platform,
        overrides,
        definitions: guestDefinitions
      })
    }
    if (!this.pending && !this.entries.length) {
      return { type: 'pass' } as const
    }
    if (textInputOwnsComposition(input) || shortcutProducesText(input, this.platform)) {
      return { type: 'text' } as const
    }
    if (input.isAutoRepeat) {
      return this.pending ? ({ type: 'ignore-repeat' } as const) : ({ type: 'pass' } as const)
    }
    const entries = this.entries.filter(({ actionId }) => isAvailable(ctx, actionId))
    const result = this.matcher.step(input, entries, this.platform, 'browser')
    if (result.type !== 'pending') {
      return result
    }
    const token = ++nextToken
    this.pending = { token, snapshot: result.snapshot, overrides }
    return { ...result, token }
  }
}
