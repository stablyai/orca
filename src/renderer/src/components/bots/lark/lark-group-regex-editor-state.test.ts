// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { applyLarkGroupRegexTriggerUpdate } from '#shared/lark/lark-group-regex-rules'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import {
  extractLarkGroupRegexErrorCode,
  isStaleLarkGroupRegexErrorCode
} from './lark-group-regex-copy'
import {
  beginRegexRuleSave,
  buildRegexRuleClearUpdate,
  buildRegexRuleSavePayload,
  buildRegexRuleTogglePayload,
  closeRegexEditor,
  finishRegexRuleSave,
  INITIAL_REGEX_EDITOR_STATE,
  isRegexEditorLocked,
  openRegexEditor,
  updateRegexEditorDraft
} from './lark-group-regex-editor-state'
import { attachLarkRegexEscapeGuard } from './lark-group-regex-escape-guard'

describe('lark-group-regex-editor-state concurrent save lock and draft preservation', () => {
  it('blocks editor A saves and draft edits while group B save is pending, and ignores stale save completions', () => {
    // 1) Owner opens editor A and types an unsaved draft.
    let state = openRegexEditor(
      INITIAL_REGEX_EDITOR_STATE,
      { chatId: 'oc_a', chatName: 'Group A' },
      { appId: 'cli_a1b2c3d4e5f60001', chatId: 'oc_a', enabled: true, pattern: '^old' }
    )
    const sessionA = state.editing!.sessionId
    state = updateRegexEditorDraft(state, sessionA, '^告警|故障')
    expect(state.editing?.draft).toBe('^告警|故障')
    expect(isRegexEditorLocked(state)).toBe(false)

    // 2) Owner toggles group B: both editors lock immediately via isRegexEditorLocked.
    const saveB = beginRegexRuleSave(state, 'oc_b')
    expect(saveB.accepted).toBe(true)
    if (!saveB.accepted) {
      return
    }
    state = saveB.state
    expect(isRegexEditorLocked(state)).toBe(true)
    expect(state.busyChatId).toBe('oc_b')

    // 3) Overlapping save from editor A, switching editor to B, editing draft A, or closing editor A are all blocked.
    const overlappingSaveA = beginRegexRuleSave(state, 'oc_a')
    expect(overlappingSaveA.accepted).toBe(false)
    expect(overlappingSaveA.state.busyChatId).toBe('oc_b')
    expect(openRegexEditor(state, { chatId: 'oc_b' }, undefined)).toBe(state)
    expect(updateRegexEditorDraft(state, sessionA, '^mutated')).toBe(state)
    expect(closeRegexEditor(state)).toBe(state)

    // 4) Stale/mismatched saveId cannot prematurely unlock group B's active save.
    expect(finishRegexRuleSave(state, saveB.saveId + 99, { ok: true })).toBe(state)
    expect(isRegexEditorLocked(state)).toBe(true)

    // 5) Group B finishes cleanly: editor A stays open with its exact unsaved draft intact.
    state = finishRegexRuleSave(state, saveB.saveId, { ok: true })
    expect(isRegexEditorLocked(state)).toBe(false)
    expect(state.editing?.sessionId).toBe(sessionA)
    expect(state.editing?.draft).toBe('^告警|故障')
  })

  it('preserves unsaved drafts on failed save and only closes the exact matching session and submitted draft', () => {
    // New-rule editor: draft lives in section state so optimistic list insertion cannot reset it on failure.
    let state = openRegexEditor(
      INITIAL_REGEX_EDITOR_STATE,
      { chatId: 'oc_new', chatName: 'On-call' },
      undefined
    )
    const session1 = state.editing!.sessionId
    state = updateRegexEditorDraft(state, session1, '^oncall\\b')

    const failedSave = beginRegexRuleSave(state, 'oc_new')
    expect(failedSave.accepted).toBe(true)
    if (!failedSave.accepted) {
      return
    }
    state = finishRegexRuleSave(failedSave.state, failedSave.saveId, {
      ok: false,
      errorText: 'RPC failed'
    })
    expect(isRegexEditorLocked(state)).toBe(false)
    expect(state.errorText).toBe('RPC failed')
    expect(state.editing?.sessionId).toBe(session1)
    expect(state.editing?.draft).toBe('^oncall\\b')

    // Successful completion with a different submittedDraft (or different session) never closes newer draft.
    const save2 = beginRegexRuleSave(state, 'oc_new')
    expect(save2.accepted).toBe(true)
    if (!save2.accepted) {
      return
    }
    const keptOnDraftMismatch = finishRegexRuleSave(save2.state, save2.saveId, {
      ok: true,
      closeTarget: { sessionId: session1, submittedDraft: '^older' }
    })
    expect(keptOnDraftMismatch.editing?.draft).toBe('^oncall\\b')

    const keptOnSessionMismatch = finishRegexRuleSave(save2.state, save2.saveId, {
      ok: true,
      closeTarget: { sessionId: session1 + 1, submittedDraft: '^oncall\\b' }
    })
    expect(keptOnSessionMismatch.editing?.draft).toBe('^oncall\\b')

    // Exact sessionId + submittedDraft closes the editor cleanly.
    const closed = finishRegexRuleSave(save2.state, save2.saveId, {
      ok: true,
      closeTarget: { sessionId: session1, submittedDraft: '^oncall\\b' }
    })
    expect(closed.editing).toBeNull()
    expect(isRegexEditorLocked(closed)).toBe(false)
  })

  it('builds partial update-only payloads for existing rules so stale editors never overwrite enabled or recreate deleted rules', () => {
    const newEditor = openRegexEditor(
      INITIAL_REGEX_EDITOR_STATE,
      { chatId: 'oc_new', chatName: 'New Group' },
      undefined
    )
    const createPayload = buildRegexRuleSavePayload(newEditor.editing!, '^告警')
    expect(createPayload).toEqual({
      enabled: true,
      pattern: '^告警',
      ruleId: expect.any(String),
      requireAbsent: true
    })

    // Reproduces r5056366496: when post-create bots.list refresh is skipped or fails,
    // optimistic renderer ruleId and host-persisted ruleId MUST match so follow-up edits succeed.
    const appId = 'cli_a1b2c3d4e5f60001'
    const baseBot: Bot = {
      id: 'bot_1',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'w1',
      agent: 'codex',
      avatar: null,
      paused: false,
      permissionMode: 'ask',
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      chatSessionId: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1,
      larkApps: [{ appId, region: 'feishu' }]
    }
    const optimisticBot = applyBotUpdates(baseBot, {
      setLarkGroupRegexTrigger: {
        appId,
        chatId: 'oc_new',
        chatName: 'New Group',
        rule: createPayload
      }
    })
    const hostCreated = applyLarkGroupRegexTriggerUpdate(
      baseBot,
      { appId, chatId: 'oc_new', chatName: 'New Group', rule: createPayload },
      { requireLinkedApp: true }
    )
    expect(hostCreated.ok).toBe(true)
    if (!hostCreated.ok) {
      return
    }
    const optimisticRule = optimisticBot.larkGroupRegexTriggers![0]!
    const hostBot = { ...baseBot, larkGroupRegexTriggers: hostCreated.rules }
    expect(optimisticRule.ruleId).toBe(hostCreated.rules![0]!.ruleId)

    // Same-window toggle & pattern edit using the optimistic rule (no refresh) must succeed on host.
    const hostToggled = applyLarkGroupRegexTriggerUpdate(
      hostBot,
      { appId, chatId: 'oc_new', rule: buildRegexRuleTogglePayload(optimisticRule, false) },
      { requireLinkedApp: true }
    )
    expect(hostToggled.ok).toBe(true)
    const reopened = openRegexEditor(
      INITIAL_REGEX_EDITOR_STATE,
      { chatId: 'oc_new', chatName: 'New Group' },
      optimisticRule
    )
    const hostEdited = applyLarkGroupRegexTriggerUpdate(
      {
        ...baseBot,
        larkGroupRegexTriggers: hostToggled.ok ? hostToggled.rules : hostBot.larkGroupRegexTriggers
      },
      { appId, chatId: 'oc_new', rule: buildRegexRuleSavePayload(reopened.editing!, '^严重告警') },
      { requireLinkedApp: true }
    )
    expect(hostEdited.ok).toBe(true)
    if (hostEdited.ok) {
      expect(hostEdited.rules?.[0]).toMatchObject({ enabled: false, pattern: '^严重告警' })
    }

    // Dual-window stale Add fails atomically when another window already created a rule (different OR same pattern).
    const staleWindow2Add = openRegexEditor(
      INITIAL_REGEX_EDITOR_STATE,
      { chatId: 'oc_new', chatName: 'New Group' },
      undefined
    )
    const staleAddDiff = applyLarkGroupRegexTriggerUpdate(
      hostBot,
      {
        appId,
        chatId: 'oc_new',
        rule: buildRegexRuleSavePayload(staleWindow2Add.editing!, '^other')
      },
      { requireLinkedApp: true }
    )
    expect(staleAddDiff).toEqual({ ok: false, error: 'lark_group_regex_rule_exists' })
    const staleAddSamePattern = applyLarkGroupRegexTriggerUpdate(
      hostBot,
      {
        appId,
        chatId: 'oc_new',
        rule: buildRegexRuleSavePayload(staleWindow2Add.editing!, '^告警')
      },
      { requireLinkedApp: true }
    )
    expect(staleAddSamePattern).toEqual({ ok: false, error: 'lark_group_regex_rule_exists' })

    // Dual-window Clear rejects deleting a rule replaced with the exact same pattern (different ruleId),
    // while same-window Clear using the optimistic ruleId succeeds without a prior refresh.
    const replacedHostBot = {
      ...baseBot,
      larkGroupRegexTriggers: [
        {
          appId,
          chatId: 'oc_new',
          chatName: 'New Group',
          ruleId: 'rule_v2',
          enabled: true,
          pattern: '^告警'
        }
      ]
    }
    const staleClearReplaced = applyLarkGroupRegexTriggerUpdate(
      replacedHostBot,
      buildRegexRuleClearUpdate(appId, optimisticRule),
      { requireLinkedApp: true }
    )
    expect(staleClearReplaced).toEqual({ ok: false, error: 'lark_group_regex_rule_changed' })

    const sameWindowClear = applyLarkGroupRegexTriggerUpdate(
      hostBot,
      buildRegexRuleClearUpdate(appId, optimisticRule),
      { requireLinkedApp: true }
    )
    expect(sameWindowClear).toEqual({ ok: true, rules: undefined })

    // Legacy unversioned rule replaced by a versioned rule with the same pattern rejects stale clear & edit.
    const legacyRule = { appId, chatId: 'oc_new', enabled: true, pattern: '^告警' }
    expect(
      applyLarkGroupRegexTriggerUpdate(
        replacedHostBot,
        buildRegexRuleClearUpdate(appId, legacyRule),
        { requireLinkedApp: true }
      )
    ).toEqual({ ok: false, error: 'lark_group_regex_rule_changed' })

    const existingEditor = openRegexEditor(
      INITIAL_REGEX_EDITOR_STATE,
      { chatId: 'oc_existing', chatName: 'Existing Group' },
      {
        appId: 'cli_a1b2c3d4e5f60001',
        chatId: 'oc_existing',
        ruleId: 'rule_v1',
        enabled: true,
        pattern: '^old'
      }
    )
    const editPayload = buildRegexRuleSavePayload(existingEditor.editing!, '^new')
    expect(editPayload).toEqual({
      pattern: '^new',
      requireExisting: true,
      expectedRuleId: 'rule_v1',
      expectedPattern: '^old'
    })
    expect('enabled' in editPayload).toBe(false)

    const togglePayload = buildRegexRuleTogglePayload({ ruleId: 'rule_v1' }, false)
    expect(togglePayload).toEqual({
      enabled: false,
      requireExisting: true,
      expectedRuleId: 'rule_v1'
    })
    expect('pattern' in togglePayload).toBe(false)

    expect(
      extractLarkGroupRegexErrorCode(new Error('Invalid argument: lark_group_regex_rule_exists'))
    ).toBe('rule_exists')
    expect(
      extractLarkGroupRegexErrorCode(new Error('Invalid argument: lark_group_regex_rule_not_found'))
    ).toBe('rule_not_found')
    expect(
      extractLarkGroupRegexErrorCode(new Error('Invalid argument: lark_group_regex_rule_changed'))
    ).toBe('rule_changed')
    expect(isStaleLarkGroupRegexErrorCode('rule_exists')).toBe(true)
    expect(isStaleLarkGroupRegexErrorCode('rule_changed')).toBe(true)
    expect(isStaleLarkGroupRegexErrorCode('rule_not_found')).toBe(true)
    expect(isStaleLarkGroupRegexErrorCode('unsafe_pattern')).toBe(false)

    // Failed stale save preserves draft and flags staleConflict for UI refresh action.
    const started = beginRegexRuleSave(
      staleWindow2Add.editing ? staleWindow2Add : INITIAL_REGEX_EDITOR_STATE,
      'oc_new'
    )
    expect(started.accepted).toBe(true)
    if (started.accepted) {
      const failed = finishRegexRuleSave(started.state, started.saveId, {
        ok: false,
        errorText: 'Rule exists',
        staleConflict: true
      })
      expect(failed.staleConflict).toBe(true)
      expect(failed.errorText).toBe('Rule exists')
      expect(failed.editing?.chatId).toBe('oc_new')
    }
  })
})

describe('attachLarkRegexEscapeGuard across page, panel, ancestor capture, and isolation', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  const fireEscape = (target: EventTarget, extra: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      ...extra
    })
    target.dispatchEvent(event)
    return event
  }

  it('blocks page document-capture, document-bubble, and ancestor-capture Escape while saving, then restores on settle', () => {
    const pageCard = document.createElement('div')
    pageCard.setAttribute('data-settings-card', '')
    const ancestor = document.createElement('div')
    const editor = document.createElement('div')
    const input = document.createElement('input')
    editor.append(input)
    ancestor.append(editor)
    pageCard.append(ancestor)
    document.body.append(pageCard)

    const onCancel = vi.fn()
    const onDocCapture = vi.fn()
    const onDocBubble = vi.fn()
    const onAncestorCapture = vi.fn()
    document.addEventListener('keydown', onDocCapture, true)
    document.addEventListener('keydown', onDocBubble)
    ancestor.addEventListener('keydown', onAncestorCapture, true)

    try {
      // Saving: blocks Escape from input AND from document.body (disabled input focus drop).
      const detachSaving = attachLarkRegexEscapeGuard({ root: editor, saving: true, onCancel })
      const evInput = fireEscape(input)
      const evBody = fireEscape(document.body)
      const evAncestor = fireEscape(ancestor)
      expect(evInput.defaultPrevented).toBe(true)
      expect(evBody.defaultPrevented).toBe(true)
      expect(evAncestor.defaultPrevented).toBe(true)
      expect(onCancel).not.toHaveBeenCalled()
      expect(onDocCapture).not.toHaveBeenCalled()
      expect(onDocBubble).not.toHaveBeenCalled()
      expect(onAncestorCapture).not.toHaveBeenCalled()
      detachSaving()

      // After failure (saving=false, editor still mounted): Escape inside editor cancels editor only;
      // Escape outside editor (or after closing) restores normal page/document exit.
      const detachIdle = attachLarkRegexEscapeGuard({ root: editor, saving: false, onCancel })
      fireEscape(input)
      expect(onCancel).toHaveBeenCalledTimes(1)
      expect(onDocCapture).not.toHaveBeenCalled()
      detachIdle()

      // Editor closed/unmounted after cancel or success: normal Escape reaches page/document handlers.
      fireEscape(document.body)
      expect(onDocCapture).toHaveBeenCalledTimes(1)
      expect(onDocBubble).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener('keydown', onDocCapture, true)
      document.removeEventListener('keydown', onDocBubble)
      ancestor.removeEventListener('keydown', onAncestorCapture, true)
    }
  })

  it('blocks panel and connector-section Escape while saving without affecting hidden rows, overlays, IME, or unrelated panes', () => {
    const panelWrap = document.createElement('div')
    const screen = document.createElement('div')
    screen.setAttribute('data-settings-screen', '')
    const section = document.createElement('section')
    const editor = document.createElement('div')
    const input = document.createElement('input')
    editor.append(input)
    section.append(editor)
    screen.append(section)
    panelWrap.append(screen)

    const otherPane = document.createElement('div')
    const otherInput = document.createElement('textarea')
    otherPane.append(otherInput)
    document.body.append(panelWrap, otherPane)

    const onPanelKeyDown = vi.fn()
    const onSectionKeyDown = vi.fn()
    const onOtherPaneKeyDown = vi.fn()
    panelWrap.addEventListener('keydown', onPanelKeyDown)
    section.addEventListener('keydown', onSectionKeyDown)
    otherPane.addEventListener('keydown', onOtherPaneKeyDown)

    const detach = attachLarkRegexEscapeGuard({ root: editor, saving: true, onCancel: vi.fn() })
    try {
      // Panel and connector-section Escape blocked while saving.
      fireEscape(input)
      fireEscape(screen)
      expect(onPanelKeyDown).not.toHaveBeenCalled()
      expect(onSectionKeyDown).not.toHaveBeenCalled()

      // Unrelated sibling pane is NOT affected.
      fireEscape(otherInput)
      expect(onOtherPaneKeyDown).toHaveBeenCalledTimes(1)

      // IME composition Escape is NOT blocked.
      fireEscape(input, { isComposing: true })
      expect(onSectionKeyDown).toHaveBeenCalledTimes(1)
      expect(onPanelKeyDown).toHaveBeenCalledTimes(1)

      // Hidden ancestor disables the guard completely.
      section.setAttribute('hidden', '')
      fireEscape(screen)
      expect(onPanelKeyDown).toHaveBeenCalledTimes(2)
      section.removeAttribute('hidden')

      // Visible modal dialog overlay owns Escape.
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      Object.defineProperty(dialog, 'getClientRects', {
        configurable: true,
        value: () => [{ width: 200, height: 100 }]
      })
      const onDialogKeyDown = vi.fn()
      dialog.addEventListener('keydown', onDialogKeyDown)
      document.body.append(dialog)
      fireEscape(dialog)
      expect(onDialogKeyDown).toHaveBeenCalledTimes(1)
    } finally {
      detach()
    }

    // Once saving finishes and guard detaches, panel Escape exits normally.
    fireEscape(screen)
    expect(onPanelKeyDown).toHaveBeenCalledTimes(3)
  })
})
