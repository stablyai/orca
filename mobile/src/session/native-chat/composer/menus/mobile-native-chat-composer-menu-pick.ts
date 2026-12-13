import {
  applyMentionSuggestion,
  type ComposerAutocomplete
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { applyPickerSuggestion } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-triggers'
import { isNativeChatWorkspaceCommand } from '../../../../../../src/shared/native-chat/input/commands/native-chat-workspace-commands'
import {
  structuredAgentSessionModePickDraft,
  structuredAgentSessionPickEntersGoalMode
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-goal-mode'
import {
  agentSessionInteractionCommand,
  type AgentSessionInteractionMode
} from '../../../../../../src/shared/agent-session/options/permissions/agent-session-interaction-mode'
import {
  isMentionBotRow,
  isWorkspaceMenuRow,
  type ComposerMenuRow
} from './MobileNativeChatComposerMenu'
import {
  applyWorkspaceMenuRowPick,
  type useMobileNativeChatWorkspacePicker
} from './use-mobile-native-chat-workspace-picker'
import type { useMobileNativeChatMentionBotMenu } from './use-mobile-native-chat-mention-bot-menu'

export function pickMobileComposerMenuRow(
  row: ComposerMenuRow,
  ctx: {
    value: string
    cursor: number
    agent: string | null
    editing?: boolean
    structuredCatalog?: unknown
    interactionModeSupported?: boolean
    admitsInteractionMode?: (mode: AgentSessionInteractionMode) => boolean
    onPickInteractionMode?: (mode: AgentSessionInteractionMode) => void
    goalMode?: { hostSetsGoals: boolean; enter?: () => void }
    autocompleteMode: 'none' | 'slash' | 'mention'
    mention: Extract<ComposerAutocomplete, { mode: 'mention' }> | null
    botMenu: ReturnType<typeof useMobileNativeChatMentionBotMenu>
    workspacePicker: ReturnType<typeof useMobileNativeChatWorkspacePicker>
    fileReference?: (path: string) => string | undefined
    refuseCommand?: (token: string) => boolean
    onPickOrcaCommand?: (token: string) => void
    onPickSkill?: (skill: Extract<ComposerMenuRow, { kind: 'skill' }>) => void
    setMenuKind: (kind: null) => void
    setDraft: (next: string) => void
    placeCaret: (at: number) => void
    focusField: () => void
  }
): void {
  const { value, cursor, setDraft, placeCaret, focusField } = ctx
  if (isWorkspaceMenuRow(row)) {
    if (ctx.workspacePicker.trigger) {
      focusField()
      applyWorkspaceMenuRowPick({
        row,
        trigger: ctx.workspacePicker.trigger,
        pickRow: ctx.workspacePicker.pick,
        value,
        cursor,
        setDraft,
        placeCaret
      })
    }
    return
  }
  if (ctx.autocompleteMode === 'none' || (row.kind === 'skill' && row.unavailableReason)) {
    return
  }
  if (row.kind === 'command' && ctx.refuseCommand?.(row.token)) {
    return
  }
  if (row.kind === 'command' && row.orcaOwned) {
    ctx.onPickOrcaCommand?.(row.token)
    if (isNativeChatWorkspaceCommand(row.name)) {
      ctx.setMenuKind(null)
      focusField()
      const next = applyPickerSuggestion(value, cursor, row)
      setDraft(next.draft)
      placeCaret(next.caret)
      return
    }
  }
  const enterGoalMode = ctx.goalMode?.enter
  const changeMode = ctx.onPickInteractionMode
  const mode =
    !ctx.editing &&
    ctx.structuredCatalog &&
    ctx.interactionModeSupported &&
    row.kind === 'command' &&
    row.orcaOwned
      ? agentSessionInteractionCommand(ctx.agent ?? '', row.token)
      : null
  const modeDraft =
    mode !== null && row.kind === 'command'
      ? structuredAgentSessionModePickDraft(value, cursor, row)
      : null
  if (mode !== null && (!modeDraft || !changeMode || !ctx.admitsInteractionMode?.(mode))) {
    focusField()
    return
  }
  ctx.setMenuKind(null)
  focusField()
  if (isMentionBotRow(row)) {
    const botToken = ctx.botMenu.pick(row, ctx.mention)
    if (botToken !== null) {
      const next = applyMentionSuggestion(value, cursor, '', botToken, ctx.botMenu.nameMatches)
      setDraft(next.draft)
      placeCaret(next.caret)
    }
    return
  }
  if (row.kind === 'file' || row.kind === 'member') {
    const next =
      row.kind === 'file'
        ? applyMentionSuggestion(value, cursor, row.path, ctx.fileReference?.(row.path))
        : applyMentionSuggestion(value, cursor, row.name, `@${row.name}`)
    setDraft(next.draft)
    placeCaret(next.caret)
    return
  }
  if (
    mode !== null ||
    (enterGoalMode &&
      structuredAgentSessionPickEntersGoalMode(row, ctx.goalMode?.hostSetsGoals === true))
  ) {
    const next = modeDraft ?? structuredAgentSessionModePickDraft(value, cursor, row)
    if (!next) {
      return
    }
    if (mode !== null) {
      changeMode?.(mode)
    }
    setDraft(next.draft)
    placeCaret(next.caret)
    if (mode === null) {
      enterGoalMode?.()
    }
    return
  }
  const next = applyPickerSuggestion(value, cursor, row)
  const leadingSkill =
    row.kind === 'skill' && next.insertedToken && next.caret === row.token.length + 1
  setDraft(leadingSkill ? `${row.token} ${next.draft.slice(next.caret).trimStart()}` : next.draft)
  if (row.kind === 'skill') {
    ctx.onPickSkill?.(row)
  }
  placeCaret(next.caret)
}
