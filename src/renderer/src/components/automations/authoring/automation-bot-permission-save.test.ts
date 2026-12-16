import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Automation,
  AutomationBotTarget
} from '../../../../../shared/automations/automation-definition'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import { resolveBotAutomationPermission } from '../../../../../shared/automations/bot-automation-permission'
import { AutomationBotTarget as AutomationBotTargetSchema } from '../../../../../shared/rpc-contract/automation-bot-params'
import {
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel
} from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { resetAutomationCapabilityProbes } from '../hosts/automation-capability-probe'
import { updateAutomationForTarget } from '../hosts/automation-host-client'
import { createAutomationForDestination } from '../hosts/automation-scoped-list-client'
import { AutomationBotPermissionField } from './AutomationBotPermissionField'
import { runBotEventChatHandoff, saveBotAutomation } from './automation-bot-save'
import { buildAutomationEditDraft } from './automation-edit-draft'

const REMOTE_AUTHORITY = { kind: 'runtime' as const, environmentId: 'env-1', pairingRevision: 3 }
const DEST = { selector: { kind: 'self' as const } }
const BASE_TARGET: AutomationBotTarget = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
const SCHEDULED_AT = Date.UTC(2030, 0, 1, 9, 0)
const identityT = (_key: string, fallback?: string) => fallback ?? _key

function makeAutomation(bot: AutomationBotTarget): Automation {
  return {
    id: 'auto-1',
    name: 'Nightly',
    prompt: 'Old prompt',
    precheck: null,
    agentId: 'antigravity',
    bot,
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'folder:fw-1',
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: SCHEDULED_AT,
    enabled: true,
    nextRunAt: SCHEDULED_AT,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: 1,
    updatedAt: 1
  }
}

type EnvCallArgs = {
  selector: string
  method: string
  params?: unknown
  expectedEnvironmentRuntimeId?: string
}

type LocalCallArgs = { method: string; params?: unknown }

function installWindowTransport(
  envHandler: (args: EnvCallArgs) => unknown,
  localHandler?: (args: LocalCallArgs) => unknown
) {
  const envCall = vi.fn(async (args: EnvCallArgs) => envHandler(args))
  const localCall = vi.fn(async (args: LocalCallArgs) =>
    localHandler ? localHandler(args) : { id: 'local', ok: true, result: { automations: [] } }
  )
  vi.stubGlobal('window', {
    api: {
      runtime: { call: localCall },
      runtimeEnvironments: { call: envCall }
    }
  })
  return { envCall, localCall }
}

function statusWithCapabilities(runtimeId: string, capabilities: readonly string[]) {
  const base = createCompatibleRuntimeStatusResponse(runtimeId)
  return { ...base, result: { ...base.result, capabilities: [...capabilities] } }
}

function makeEditSaveContext(
  row: Automation,
  nextBot: AutomationBotTarget,
  prompt: string,
  hostTarget: { kind: 'local' } | { kind: 'environment'; environmentId: string }
) {
  const setEditorNotice = vi.fn()
  const draft = { ...buildAutomationEditDraft(row), prompt, bot: nextBot }
  const saveContext = {
    local: {
      draft,
      draftAtOpen: buildAutomationEditDraft(row),
      editingAutomationId: row.id,
      editingRowKey: null,
      automations: [row],
      setEditorNotice,
      setEditorNoticeHost: vi.fn(),
      setAutomations: vi.fn(),
      setDraft: vi.fn(),
      setSelectedAutomationRunPageId: vi.fn(),
      setSelectedRowKey: vi.fn(),
      selectAutomationId: vi.fn(),
      setCreateOpen: vi.fn()
    },
    destination: {
      automationDispatchContext: {
        capturedOwners: new Map(),
        authority: hostTarget.kind === 'local' ? { kind: 'desktop' as const } : REMOTE_AUTHORITY
      },
      automationHostTarget: hostTarget,
      createDestination: { control: { entries: [] } },
      invalidateRowHost: vi.fn(),
      invalidateWrittenHost: vi.fn()
    },
    pageRefresh: {
      hydratePersistedUIState: vi.fn(async () => {}),
      refresh: vi.fn(async () => {})
    }
  }
  return { draft, setEditorNotice, saveContext }
}

describe('Desktop bot permission save guard, legacy draft, and downgrade presentation', () => {
  beforeEach(() => {
    clearRuntimeCompatibilityCache()
    resetAutomationCapabilityProbes()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    clearRuntimeCompatibilityCache()
    resetAutomationCapabilityProbes()
  })

  it('probes fresh status on uncaptured fallback even with recent cached success, refuses degraded/unknown hosts with 0 writes, and binds expectedEnvironmentRuntimeId when supported', async () => {
    const cachedSupported = createCompatibleRuntimeStatusResponse('rt-old-cached').result
    markRuntimeEnvironmentCompatible('env-1', cachedSupported)

    const degradedCalls: EnvCallArgs[] = []
    installWindowTransport((args) => {
      degradedCalls.push(args)
      if (args.method === 'status.get') {
        return statusWithCapabilities('rt-downgraded', [])
      }
      throw new Error(`unexpected write method ${args.method}`)
    })

    const current = makeAutomation({ ...BASE_TARGET, permissionMode: 'full-access' })
    await expect(
      updateAutomationForTarget(
        current,
        { prompt: 'Edited prompt' },
        { kind: 'environment', environmentId: 'env-1' },
        { requireBotPermissionMode: true }
      )
    ).rejects.toThrow(/newer Orca server/)
    expect(degradedCalls.map((c) => c.method)).toEqual(['status.get'])

    markRuntimeEnvironmentCompatible('env-1', cachedSupported)
    const failingCalls: EnvCallArgs[] = []
    installWindowTransport((args) => {
      failingCalls.push(args)
      if (args.method === 'status.get') {
        return {
          id: 'status',
          ok: false,
          error: { code: 'unavailable', message: 'Host status unknown' }
        }
      }
      throw new Error(`unexpected write method ${args.method}`)
    })
    await expect(
      updateAutomationForTarget(
        current,
        { prompt: 'Edited prompt' },
        { kind: 'environment', environmentId: 'env-1' },
        { requireBotPermissionMode: true }
      )
    ).rejects.toThrow(/Host status unknown/)
    expect(failingCalls.map((c) => c.method)).toEqual(['status.get'])

    markRuntimeEnvironmentCompatible('env-1', cachedSupported)
    const supportedCalls: EnvCallArgs[] = []
    installWindowTransport((args) => {
      supportedCalls.push(args)
      if (args.method === 'status.get') {
        return createCompatibleRuntimeStatusResponse('rt-fresh')
      }
      if (args.method === 'automation.update') {
        return { id: 'u1', ok: true, result: { automation: current } }
      }
      return { id: 'ok', ok: true, result: { automations: [current] } }
    })
    await updateAutomationForTarget(
      current,
      { prompt: 'Edited prompt' },
      { kind: 'environment', environmentId: 'env-1' },
      { requireBotPermissionMode: true }
    )
    expect(supportedCalls.map((c) => c.method)).toEqual(['status.get', 'automation.update'])
    expect(supportedCalls[1]?.expectedEnvironmentRuntimeId).toBe('rt-fresh')

    const writeMethods: string[] = []
    installWindowTransport((args) => {
      if (args.method === 'status.get') {
        const withoutPerm = (
          createCompatibleRuntimeStatusResponse('rt-old').result.capabilities ?? []
        ).filter((cap) => cap !== AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY)
        return statusWithCapabilities('rt-old', withoutPerm)
      }
      if (args.method === 'automation.list') {
        return { id: 'l1', ok: true, result: { automations: [] } }
      }
      writeMethods.push(args.method)
      return { id: 'w1', ok: true, result: { automation: current } }
    })

    await expect(
      createAutomationForDestination(
        REMOTE_AUTHORITY,
        {
          name: 'Nightly',
          prompt: 'Run',
          agentId: 'antigravity',
          bot: { ...BASE_TARGET, permissionMode: 'full-access' },
          projectId: '',
          workspaceMode: 'existing',
          timezone: 'UTC',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: SCHEDULED_AT
        },
        DEST,
        { requireBotPermissionMode: true }
      )
    ).rejects.toThrow(/newer Orca server/)

    for (const entry of [
      {
        saved: BASE_TARGET,
        next: { ...BASE_TARGET, permissionMode: 'full-access' as const },
        prompt: 'Old prompt'
      },
      {
        saved: { ...BASE_TARGET, permissionMode: 'full-access' as const },
        next: BASE_TARGET,
        prompt: 'Old prompt'
      },
      {
        saved: { ...BASE_TARGET, permissionMode: null },
        next: { ...BASE_TARGET, permissionMode: null },
        prompt: 'New prompt'
      }
    ]) {
      const row = makeAutomation(entry.saved)
      const { draft, setEditorNotice, saveContext } = makeEditSaveContext(
        row,
        entry.next,
        entry.prompt,
        { kind: 'environment', environmentId: 'env-1' }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal AutomationSaveContext fixture for saveBotAutomation.
      await saveBotAutomation(saveContext as never, entry.next, {
        hour: 9,
        minute: 0,
        now: SCHEDULED_AT
      })
      expect(setEditorNotice).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/newer Orca server/) })
      )
      expect(draft.prompt).toBe(entry.prompt)
    }
    expect(writeMethods).toEqual([])
  })

  it('sends real save patches for explicit runsIn: null repair and omitted runsIn clear, and renders neutral downgrade state', async () => {
    const sentUpdates: Record<string, unknown>[] = []
    const recordLocal = (currentRow: Automation) =>
      installWindowTransport(
        () => createCompatibleRuntimeStatusResponse('rt-unused'),
        (args) => {
          if (args.method === 'automation.list') {
            return { id: 'l', ok: true, result: { automations: [currentRow] } }
          }
          if (args.method === 'automation.update') {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Captures wire updates emitted by saveBotAutomation.
            const params = args.params as { updates: Record<string, unknown> }
            sentUpdates.push(params.updates)
            return { id: 'u', ok: true, result: { automation: currentRow } }
          }
          return { id: 'ok', ok: true, result: {} }
        }
      )

    // Explicit runsIn: null + ask repaired to runsIn: 'new' must emit bot.runsIn: 'new' preserving 'ask'.
    const rawNullRunsIn: unknown = {
      botId: 'bot-1',
      runsIn: null,
      resultsTo: 'chat',
      permissionMode: 'ask'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates corrupted stored target with explicit runsIn: null.
    const nullRunsInRow = makeAutomation(rawNullRunsIn as AutomationBotTarget)
    recordLocal(nullRunsInRow)
    const repairedTarget: AutomationBotTarget = { ...BASE_TARGET, permissionMode: 'ask' }
    const nullRepair = makeEditSaveContext(nullRunsInRow, repairedTarget, nullRunsInRow.prompt, {
      kind: 'local'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal AutomationSaveContext fixture for saveBotAutomation.
    await saveBotAutomation(nullRepair.saveContext as never, repairedTarget, {
      hour: 9,
      minute: 0,
      now: SCHEDULED_AT
    })
    expect(sentUpdates[0]).toEqual({ bot: repairedTarget })
    expect(AutomationBotTargetSchema.safeParse(sentUpdates[0]?.bot).success).toBe(true)

    // Omitted runsIn (undefined) opened without changes needs no bot patch; clearing via real save emits schema-valid runsIn: 'new' + permissionMode: null.
    const rawOmitted: unknown = { botId: 'bot-1', resultsTo: 'chat', permissionMode: 'ask' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates legacy stored target with omitted runsIn.
    const omittedRow = makeAutomation(rawOmitted as AutomationBotTarget)
    recordLocal(omittedRow)
    const openedDraft = buildAutomationEditDraft(omittedRow)
    expect(openedDraft.bot?.runsIn).toBe('new')
    const unchanged = makeEditSaveContext(omittedRow, openedDraft.bot!, omittedRow.prompt, {
      kind: 'local'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal AutomationSaveContext fixture for saveBotAutomation.
    await saveBotAutomation(unchanged.saveContext as never, openedDraft.bot!, {
      hour: 9,
      minute: 0,
      now: SCHEDULED_AT
    })
    expect(sentUpdates[1]).toEqual({})

    const clearedTarget = { ...openedDraft.bot! }
    delete clearedTarget.permissionMode
    const clearing = makeEditSaveContext(omittedRow, clearedTarget, omittedRow.prompt, {
      kind: 'local'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal AutomationSaveContext fixture for saveBotAutomation.
    await saveBotAutomation(clearing.saveContext as never, clearedTarget, {
      hour: 9,
      minute: 0,
      now: SCHEDULED_AT
    })
    expect(sentUpdates[2]).toEqual({ bot: { ...BASE_TARGET, permissionMode: null } })
    expect(AutomationBotTargetSchema.safeParse(sentUpdates[2]?.bot).success).toBe(true)

    // Unsaved draft selecting accept-edits then switching to codex resolves to ask and renders neutral warning without misleading active description.
    const downgradedTarget: AutomationBotTarget = {
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      agentSetup: { agent: 'codex' },
      permissionMode: 'accept-edits'
    }
    const bot = {
      name: 'Ops',
      agent: 'antigravity' as const,
      hostId: 'local' as const,
      permissionMode: 'ask' as const
    }
    const resolved = resolveBotAutomationPermission(
      { dtstart: SCHEDULED_AT, bot: downgradedTarget },
      bot
    )
    expect(resolved).toEqual({
      kind: 'override',
      requestedMode: 'accept-edits',
      effectiveMode: 'ask',
      downgradedFrom: 'accept-edits',
      agent: 'codex'
    })
    const html = renderToStaticMarkup(
      React.createElement(AutomationBotPermissionField, {
        target: downgradedTarget,
        bot,
        eventsOnly: false,
        hasEvents: false,
        isOnce: false,
        onChange: () => {}
      })
    )
    expect(html).toContain(nativeChatPermissionModeLabel('accept-edits', identityT))
    expect(html).toContain(nativeChatPermissionModeLabel('ask', identityT))
    expect(html).not.toContain(
      nativeChatPermissionModeDescription('accept-edits', 'codex', identityT)
    )
    expect(html).not.toContain('Saved override')
  })

  it('blocks event chat handoff while the saved automation still carries a permission override and allows it after clearing and saving', () => {
    const protectedSaved = makeAutomation({ ...BASE_TARGET, permissionMode: 'full-access' })
    const draft = buildAutomationEditDraft(protectedSaved)
    expect(draft.savedBotAutomation?.hasPermissionOverride).toBe(true)

    // Clearing only in the unsaved draft still keeps the persisted override, so chat handoff stays blocked.
    const unsavedClearedDraft = { ...draft, bot: { ...BASE_TARGET } }
    const onBlocked = vi.fn()
    const onProceed = vi.fn()
    expect(
      runBotEventChatHandoff(unsavedClearedDraft.savedBotAutomation, { onBlocked, onProceed })
    ).toBe(false)
    expect(onBlocked).toHaveBeenCalledTimes(1)
    expect(onProceed).not.toHaveBeenCalled()

    // Once cleared and saved, rebuilding from the saved record restores normal chat handoff.
    const clearedSaved = makeAutomation(BASE_TARGET)
    const clearedDraft = buildAutomationEditDraft(clearedSaved)
    expect(clearedDraft.savedBotAutomation?.hasPermissionOverride).toBeUndefined()
    const onBlockedAfter = vi.fn()
    const onProceedAfter = vi.fn()
    expect(
      runBotEventChatHandoff(clearedDraft.savedBotAutomation, {
        onBlocked: onBlockedAfter,
        onProceed: onProceedAfter
      })
    ).toBe(true)
    expect(onBlockedAfter).not.toHaveBeenCalled()
    expect(onProceedAfter).toHaveBeenCalledTimes(1)
  })
})
