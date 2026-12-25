import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { applyLarkGroupRegexTriggerUpdate } from '#shared/lark/lark-group-regex-rules'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { extractLarkGroupRegexErrorCode } from './lark-group-regex-copy'
import {
  beginRegexRuleSave,
  buildRegexRuleSavePayload,
  buildRegexRuleTogglePayload,
  closeRegexEditor,
  finishRegexRuleSave,
  INITIAL_REGEX_EDITOR_STATE,
  isRegexEditorLocked,
  openRegexEditor,
  updateRegexEditorDraft
} from './lark-group-regex-editor-state'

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
      ruleId: expect.any(String)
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
      extractLarkGroupRegexErrorCode(new Error('Invalid argument: lark_group_regex_rule_not_found'))
    ).toBe('rule_not_found')
    expect(
      extractLarkGroupRegexErrorCode(new Error('Invalid argument: lark_group_regex_rule_changed'))
    ).toBe('rule_changed')
  })
})
