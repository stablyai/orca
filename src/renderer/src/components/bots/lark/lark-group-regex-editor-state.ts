// Pure editor-session and single-flight save-lock state transitions for group regex triggers.
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type {
  LarkGroupRegexTriggerRule,
  LarkGroupRegexTriggerUpdate
} from '#shared/lark/lark-group-regex-rules'
import type { LarkGroupRegexEditTarget } from './LarkGroupRegexRuleEditor'

export type LarkGroupRegexEditorState = {
  editing: LarkGroupRegexEditTarget | null
  busyChatId: string | null
  activeSaveId: number
  nextSaveId: number
  nextSessionId: number
  errorText: string | null
  staleConflict: boolean
}

export const INITIAL_REGEX_EDITOR_STATE: LarkGroupRegexEditorState = {
  editing: null,
  busyChatId: null,
  activeSaveId: 0,
  nextSaveId: 0,
  nextSessionId: 0,
  errorText: null,
  staleConflict: false
}

export function isRegexEditorLocked(state: LarkGroupRegexEditorState): boolean {
  return state.busyChatId !== null || state.activeSaveId !== 0
}

export function openRegexEditor(
  state: LarkGroupRegexEditorState,
  group: { chatId: string; chatName?: string },
  existing: LarkGroupRegexTriggerRule | undefined,
  memberGroupName?: string
): LarkGroupRegexEditorState {
  if (isRegexEditorLocked(state)) {
    return state
  }
  const sessionId = state.nextSessionId + 1
  return {
    ...state,
    nextSessionId: sessionId,
    errorText: null,
    staleConflict: false,
    editing: {
      sessionId,
      chatId: group.chatId,
      chatName: group.chatName ?? existing?.chatName ?? memberGroupName,
      ...(existing?.ruleId ? { ruleId: existing.ruleId } : {}),
      ...(existing ? { initialPattern: existing.pattern } : {}),
      draft: existing?.pattern ?? '',
      touched: false,
      isNew: !existing
    }
  }
}

/** Builds a host mutation that guards stale adds, preserves live `enabled`, and rejects delete-recreate or concurrent edits. */
export function buildRegexRuleSavePayload(
  target: Pick<LarkGroupRegexEditTarget, 'isNew' | 'ruleId' | 'initialPattern'>,
  pattern: string
): NonNullable<LarkGroupRegexTriggerUpdate['rule']> {
  if (target.isNew) {
    return {
      enabled: true,
      pattern,
      ruleId: createNonSecureContextUuid(),
      requireAbsent: true
    }
  }
  return {
    pattern,
    requireExisting: true,
    ...(target.ruleId ? { expectedRuleId: target.ruleId } : { expectUnversionedRule: true }),
    ...(target.initialPattern !== undefined ? { expectedPattern: target.initialPattern } : {})
  }
}

/** Builds a host toggle mutation that preserves live `pattern` and refuses toggling a deleted or replaced rule. */
export function buildRegexRuleTogglePayload(
  rule: Pick<LarkGroupRegexTriggerRule, 'ruleId'>,
  enabled: boolean
): NonNullable<LarkGroupRegexTriggerUpdate['rule']> {
  return {
    enabled,
    requireExisting: true,
    ...(rule.ruleId ? { expectedRuleId: rule.ruleId } : { expectUnversionedRule: true })
  }
}

/** Builds a host clear mutation that refuses deleting a rule replaced or modified in another session. */
export function buildRegexRuleClearUpdate(
  appId: string,
  rule: Pick<LarkGroupRegexTriggerRule, 'chatId' | 'chatName' | 'ruleId' | 'pattern'>
): LarkGroupRegexTriggerUpdate {
  return {
    appId,
    chatId: rule.chatId,
    ...(rule.chatName ? { chatName: rule.chatName } : {}),
    ...(rule.ruleId ? { expectedRuleId: rule.ruleId } : { expectUnversionedRule: true }),
    expectedPattern: rule.pattern,
    rule: null
  }
}

export function closeRegexEditor(state: LarkGroupRegexEditorState): LarkGroupRegexEditorState {
  if (isRegexEditorLocked(state)) {
    return state
  }
  return { ...state, editing: null, errorText: null, staleConflict: false }
}

export function updateRegexEditorDraft(
  state: LarkGroupRegexEditorState,
  sessionId: number,
  draft: string
): LarkGroupRegexEditorState {
  if (isRegexEditorLocked(state) || state.editing?.sessionId !== sessionId) {
    return state
  }
  return { ...state, editing: { ...state.editing, draft, touched: true } }
}

export function markRegexEditorTouched(
  state: LarkGroupRegexEditorState,
  sessionId: number
): LarkGroupRegexEditorState {
  if (state.editing?.sessionId !== sessionId) {
    return state
  }
  return { ...state, editing: { ...state.editing, touched: true } }
}

export function clearRegexEditorError(state: LarkGroupRegexEditorState): LarkGroupRegexEditorState {
  return state.errorText === null && !state.staleConflict
    ? state
    : { ...state, errorText: null, staleConflict: false }
}

export function beginRegexRuleSave(
  state: LarkGroupRegexEditorState,
  chatId: string,
  saveId?: number
):
  | { accepted: true; saveId: number; state: LarkGroupRegexEditorState }
  | {
      accepted: false
      state: LarkGroupRegexEditorState
    } {
  if (isRegexEditorLocked(state)) {
    return { accepted: false, state }
  }
  const assignedId = saveId ?? state.nextSaveId + 1
  return {
    accepted: true,
    saveId: assignedId,
    state: {
      ...state,
      busyChatId: chatId,
      activeSaveId: assignedId,
      nextSaveId: Math.max(state.nextSaveId, assignedId),
      errorText: null,
      staleConflict: false
    }
  }
}

export type RegexRuleSaveOutcome =
  | { ok: true; closeTarget?: { sessionId: number; submittedDraft: string } }
  | { ok: false; errorText: string; staleConflict?: boolean }

export function finishRegexRuleSave(
  state: LarkGroupRegexEditorState,
  saveId: number,
  outcome: RegexRuleSaveOutcome
): LarkGroupRegexEditorState {
  if (state.activeSaveId !== saveId) {
    return state
  }
  const base: LarkGroupRegexEditorState = {
    ...state,
    busyChatId: null,
    activeSaveId: 0
  }
  if (!outcome.ok) {
    return {
      ...base,
      errorText: outcome.errorText,
      staleConflict: Boolean(outcome.staleConflict)
    }
  }
  const close = outcome.closeTarget
  const shouldClose =
    close !== undefined &&
    base.editing?.sessionId === close.sessionId &&
    base.editing.draft === close.submittedDraft
  return shouldClose ? { ...base, editing: null, staleConflict: false } : base
}
