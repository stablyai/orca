import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Automation,
  AutomationBotTarget
} from '../../../../../shared/automations/automation-definition'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import { AutomationBotTarget as AutomationBotTargetSchema } from '../../../../../shared/rpc-contract/automation-bot-params'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { resetAutomationCapabilityProbes } from '../hosts/automation-capability-probe'
import { updateAutomationForTarget } from '../hosts/automation-host-client'
import { createAutomationForDestination } from '../hosts/automation-scoped-list-client'
import { AutomationBotPermissionField } from './AutomationBotPermissionField'
import { saveBotAutomation } from './automation-bot-save'
import { buildAutomationEditDraft } from './automation-edit-draft'

const REMOTE_AUTHORITY = { kind: 'runtime' as const, environmentId: 'env-1', pairingRevision: 3 }
const DEST = { selector: { kind: 'self' as const } }
const BASE_TARGET: AutomationBotTarget = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
const SCHEDULED_AT = Date.UTC(2030, 0, 1, 9, 0)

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

function installWindowTransport(handler: (args: EnvCallArgs) => unknown) {
  const envCall = vi.fn(async (args: EnvCallArgs) => handler(args))
  const localCall = vi.fn(async () => ({ id: 'local', ok: true, result: { automations: [] } }))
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

    // 1. Degraded host: cached success must NOT be reused; uncaptured updateAutomationForTarget must probe status.get and send 0 automation.update calls.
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

    // 2. Unknown/failed status probe also blocks with 0 writes.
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

    // 3. Supported fresh host binds expectedEnvironmentRuntimeId to the freshly probed runtime instance.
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

    // 4. All 4 sensitive scenarios (create + set/clear/prompt-only edit) keep draft and send 0 writes on degraded host.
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
      const setEditorNotice = vi.fn()
      const row = makeAutomation(entry.saved)
      const draft = { ...buildAutomationEditDraft(row), prompt: entry.prompt, bot: entry.next }
      const saveContext = {
        local: {
          draft,
          draftAtOpen: buildAutomationEditDraft(row),
          editingAutomationId: row.id,
          editingRowKey: null,
          automations: [row],
          setEditorNotice,
          setEditorNoticeHost: vi.fn()
        },
        destination: {
          automationDispatchContext: { capturedOwners: new Map(), authority: REMOTE_AUTHORITY },
          automationHostTarget: { kind: 'environment', environmentId: 'env-1' },
          createDestination: { control: { entries: [] } },
          invalidateWrittenHost: vi.fn()
        }
      }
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

  it('normalizes omitted runsIn on draft open for schema-valid clear and renders downgraded mode warning without misleading active description', () => {
    // Omitted runsIn on legacy record normalizes to 'new' in edit draft, producing schema-valid clear patch.
    const rawLegacyTarget: unknown = {
      botId: 'bot-1',
      resultsTo: 'chat',
      permissionMode: 'ask'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates legacy stored target with omitted runsIn.
    const legacy = makeAutomation(rawLegacyTarget as AutomationBotTarget)
    const draft = buildAutomationEditDraft(legacy)
    expect(draft.bot?.runsIn).toBe('new')
    const clearedPatch = { ...draft.bot!, permissionMode: null }
    expect(AutomationBotTargetSchema.safeParse(clearedPatch).success).toBe(true)

    // Switching agent from agy (accept-edits) to codex renders downgraded notice and omits misleading accept-edits active copy.
    const html = renderToStaticMarkup(
      React.createElement(AutomationBotPermissionField, {
        target: {
          botId: 'bot-1',
          runsIn: 'new',
          resultsTo: 'chat',
          agentSetup: { agent: 'codex' },
          permissionMode: 'accept-edits'
        },
        bot: { name: 'Ops', agent: 'antigravity', hostId: 'local', permissionMode: 'ask' },
        eventsOnly: false,
        hasEvents: false,
        isOnce: false,
        onChange: () => {}
      })
    )
    expect(html).toContain('Saved override (Accept edits) is not supported by Codex')
    expect(html).toContain('Ask for approval')
    expect(html).not.toContain('Approves file edits')
  })
})
