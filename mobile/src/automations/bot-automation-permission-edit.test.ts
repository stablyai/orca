import { describe, expect, it, vi } from 'vitest'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../src/shared/automations/automation-runtime-capabilities'
import { AutomationBotTarget as AutomationBotTargetSchema } from '../../../src/shared/rpc-contract/automation-bot-params'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileAutomation } from './automation-reply-schema'
import {
  assertBotPermissionHostSupportedForSave,
  botAutomationChanged,
  botAutomationDraft,
  botAutomationUpdates,
  checkBotPermissionBeforeSave,
  requiresBotPermissionModeCapability,
  resolveMobileBotPermissionView,
  runMobileBotEventChatHandoff,
  savedBotTarget
} from './bot-automation-edit-draft'

const SCHEDULED_AT = Date.UTC(2030, 0, 1, 9, 0)

function makeMobileAutomation(bot: Record<string, unknown>): MobileAutomation {
  return {
    id: 'auto-1',
    name: 'Nightly',
    prompt: 'Run checks',
    agentId: 'antigravity',
    bot,
    projectId: '',
    workspaceMode: 'existing',
    workspaceId: 'folder:fw-1',
    enabled: true,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: SCHEDULED_AT,
    nextRunAt: SCHEDULED_AT,
    baseBranch: null,
    reuseSession: false,
    precheck: null,
    missedRunGraceMinutes: 60
  }
}

describe('Mobile bot automation permission draft and capability guard', () => {
  it('builds permission-only update patches without pinning agentSetup (Agent/Model/Effort)', () => {
    const saved = makeMobileAutomation({ botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' })
    const draft = botAutomationDraft(saved)
    const nextDraft = {
      ...draft,
      target: { ...draft.target!, permissionMode: 'full-access' as const }
    }

    expect(botAutomationChanged(saved, nextDraft)).toBe(true)
    expect(requiresBotPermissionModeCapability(saved, nextDraft)).toBe(true)
    const updates = botAutomationUpdates(saved, nextDraft, SCHEDULED_AT)
    expect(updates).toEqual({
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: 'full-access' }
    })
    expect(updates.bot?.agentSetup).toBeUndefined()
  })

  it('retains malformed stored permission values, clears with explicit null, and requires host support on all 4 edit scenarios', () => {
    for (const malformed of ['own', null, { toString: null }]) {
      const saved = makeMobileAutomation({
        botId: 'bot-1',
        runsIn: 'new',
        resultsTo: 'chat',
        permissionMode: malformed
      })
      const parsed = savedBotTarget(saved)
      expect(parsed).not.toBeNull()
      expect(Object.hasOwn(parsed!, 'permissionMode')).toBe(true)

      const draft = botAutomationDraft(saved)
      // Editing only prompt preserves the malformed key and still requires host capability check.
      const promptOnly = { ...draft, prompt: 'Updated prompt' }
      expect(requiresBotPermissionModeCapability(saved, promptOnly)).toBe(true)
      expect(botAutomationUpdates(saved, promptOnly, SCHEDULED_AT)).toEqual({
        prompt: 'Updated prompt'
      })

      // Clearing removes permissionMode on draft and emits explicit null on the wire.
      const clearedTarget = { ...draft.target! }
      delete clearedTarget.permissionMode
      const clearedDraft = { ...draft, target: clearedTarget }
      expect(botAutomationChanged(saved, clearedDraft)).toBe(true)
      expect(requiresBotPermissionModeCapability(saved, clearedDraft)).toBe(true)
      expect(botAutomationUpdates(saved, clearedDraft, SCHEDULED_AT)).toEqual({
        bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: null }
      })
    }

    // Inherited automation without permissionMode does not require the capability gate.
    const plain = makeMobileAutomation({ botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' })
    expect(requiresBotPermissionModeCapability(plain, botAutomationDraft(plain))).toBe(false)
  })

  it('blocks save before any write RPC when the direct host status downgrades or lacks the capability', async () => {
    const saved = makeMobileAutomation({
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      permissionMode: 'full-access'
    })
    const draft = { ...botAutomationDraft(saved), prompt: 'Prompt edit on protected automation' }
    const makeClient = (capabilities: string[] | undefined): RpcClient => {
      const stub = {
        sendRequest: vi.fn(async (method: string) => {
          expect(method).toBe('status.get')
          return {
            id: '1',
            ok: true,
            result: { runtimeId: 'rt-1', protocolVersion: 1, capabilities }
          }
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stubs only sendRequest for status.get probe.
      return stub as unknown as RpcClient
    }

    expect(await assertBotPermissionHostSupportedForSave(makeClient([]), saved, draft)).toBe(false)
    expect(await assertBotPermissionHostSupportedForSave(makeClient(undefined), saved, draft)).toBe(
      false
    )
    expect(
      await assertBotPermissionHostSupportedForSave(
        makeClient([AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY]),
        saved,
        draft
      )
    ).toBe(true)

    // Omitted runsIn normalizes to 'new', produces schema-valid clear patch, and still probes host capability on prompt-only edit.
    const omittedRunsIn = makeMobileAutomation({
      botId: 'bot-1',
      resultsTo: 'chat',
      permissionMode: 'ask'
    })
    const omittedDraft = botAutomationDraft(omittedRunsIn)
    expect(omittedDraft.target?.runsIn).toBe('new')
    const omittedClearedTarget = { ...omittedDraft.target! }
    delete omittedClearedTarget.permissionMode
    const omittedClearUpdates = botAutomationUpdates(
      omittedRunsIn,
      { ...omittedDraft, target: omittedClearedTarget },
      SCHEDULED_AT
    )
    expect(omittedClearUpdates.bot).toEqual({
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      permissionMode: null
    })
    expect(AutomationBotTargetSchema.safeParse(omittedClearUpdates.bot).success).toBe(true)

    const degradedClient = makeClient([])
    const t = (_key: string, fallback?: string) => fallback ?? _key
    const promptOnlyOmitted = { ...omittedDraft, prompt: 'Only prompt changed' }
    expect(
      await checkBotPermissionBeforeSave(degradedClient, omittedRunsIn, promptOnlyOmitted, false, t)
    ).toMatch(/newer Orca server/)
    expect(degradedClient.sendRequest).toHaveBeenCalledWith('status.get', undefined, {
      failWhenDisconnected: true
    })

    // Unknown non-empty runsIn is never coerced to 'new', yet raw permissionMode still triggers host capability probe.
    const unknownRunsIn = makeMobileAutomation({
      botId: 'bot-1',
      runsIn: 'legacy',
      resultsTo: 'chat',
      permissionMode: 'ask'
    })
    expect(savedBotTarget(unknownRunsIn)).toBeNull()
    const unknownDraft = { ...botAutomationDraft(unknownRunsIn), prompt: 'Prompt edit' }
    expect(requiresBotPermissionModeCapability(unknownRunsIn, unknownDraft)).toBe(true)
    const degradedForUnknown = makeClient([])
    expect(
      await checkBotPermissionBeforeSave(degradedForUnknown, unknownRunsIn, unknownDraft, false, t)
    ).toMatch(/newer Orca server/)
    expect(degradedForUnknown.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('offers only modes supported by the active agent and surfaces downgraded modes accurately', () => {
    const codexView = resolveMobileBotPermissionView({
      target: {
        botId: 'bot-1',
        runsIn: 'new',
        resultsTo: 'chat',
        agentSetup: { agent: 'codex' },
        permissionMode: 'accept-edits'
      },
      bot: { agent: 'antigravity', permissionMode: 'ask' },
      sameAsBotId: 'same'
    })
    expect(codexView.downgradedFrom).toBe('accept-edits')
    expect(codexView.resolution).toMatchObject({
      kind: 'override',
      requestedMode: 'accept-edits',
      effectiveMode: 'ask',
      downgradedFrom: 'accept-edits',
      agent: 'codex'
    })
    expect(codexView.offeredPermissions).toEqual(['ask', 'auto', 'full-access'])
    expect(codexView.offeredPermissions).not.toContain('accept-edits')
    expect(codexView.selectedId).toBe('')

    const piBlockedView = resolveMobileBotPermissionView({
      target: {
        botId: 'bot-1',
        runsIn: 'new',
        resultsTo: 'chat',
        permissionMode: 'ask'
      },
      bot: { agent: 'pi' },
      sameAsBotId: 'same'
    })
    expect(piBlockedView.blockedByNoApprovals).toBe(true)
    expect(piBlockedView.offeredPermissions).toEqual(['full-access'])
    expect(piBlockedView.selectedId).toBe('')
  })

  it('blocks mobile event chat handoff while the saved automation still carries a permission override and restores it after save', () => {
    const t = (_key: string, fallback?: string) => fallback ?? _key
    const savedWithOverride = makeMobileAutomation({
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      permissionMode: 'full-access'
    })
    // Even if the unsaved draft cleared permissionMode, the persisted record still blocks chat handoff.
    const openedDraft = botAutomationDraft(savedWithOverride)
    const clearedTarget = { ...openedDraft.target! }
    delete clearedTarget.permissionMode
    const unsavedClearedDraft = { ...openedDraft, target: clearedTarget }
    expect(botAutomationUpdates(savedWithOverride, unsavedClearedDraft, SCHEDULED_AT)).toEqual({
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: null }
    })
    const onBlocked = vi.fn()
    const onProceed = vi.fn()
    expect(runMobileBotEventChatHandoff(savedWithOverride, t, { onBlocked, onProceed })).toBe(false)
    expect(onBlocked).toHaveBeenCalledTimes(1)
    expect(onProceed).not.toHaveBeenCalled()

    // After clearing and saving, the persisted record has no permissionMode so chat handoff proceeds.
    const savedCleared = makeMobileAutomation({ botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' })
    const onBlockedAfter = vi.fn()
    const onProceedAfter = vi.fn()
    expect(
      runMobileBotEventChatHandoff(savedCleared, t, {
        onBlocked: onBlockedAfter,
        onProceed: onProceedAfter
      })
    ).toBe(true)
    expect(onBlockedAfter).not.toHaveBeenCalled()
    expect(onProceedAfter).toHaveBeenCalledTimes(1)
  })
})
