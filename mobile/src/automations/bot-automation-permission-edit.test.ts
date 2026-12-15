import { describe, expect, it, vi } from 'vitest'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../src/shared/automations/automation-runtime-capabilities'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileAutomation } from './automation-reply-schema'
import {
  assertBotPermissionHostSupportedForSave,
  botAutomationChanged,
  botAutomationDraft,
  botAutomationUpdates,
  requiresBotPermissionModeCapability,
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
  })
})
