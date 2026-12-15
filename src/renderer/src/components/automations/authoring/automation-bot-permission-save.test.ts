import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Automation,
  AutomationBotTarget
} from '../../../../../shared/automations/automation-definition'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import type * as AutomationCapabilityProbe from '../hosts/automation-capability-probe'
import {
  botPermissionParamsForStatus,
  updateAutomationForTarget
} from '../hosts/automation-host-client'
import { createAutomationForDestination } from '../hosts/automation-scoped-list-client'
import { saveBotAutomation } from './automation-bot-save'

const mockCallRuntimeRpc = vi.fn()
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => mockCallRuntimeRpc(...args)
}))
vi.mock('../hosts/automation-capability-probe', async (importOriginal) => {
  const actual = await importOriginal<typeof AutomationCapabilityProbe>()
  return {
    ...actual,
    assertOwnerFencingSupported: vi.fn(async () => {}),
    assertAutomationCreateIdempotencySupported: vi.fn(async () => {}),
    prepareAutomationLaunchSetup: vi.fn(async (_authority: unknown, input: unknown) => input)
  }
})

const REMOTE_AUTHORITY = { kind: 'runtime' as const, environmentId: 'env-1', pairingRevision: 3 }
const DEST = { selector: { kind: 'self' as const } }
const BASE_TARGET: AutomationBotTarget = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }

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
    dtstart: Date.UTC(2030, 0, 1, 9, 0),
    enabled: true,
    nextRunAt: Date.UTC(2030, 0, 1, 9, 0),
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('Desktop bot permission save guard and security surface', () => {
  beforeEach(() => {
    mockCallRuntimeRpc.mockReset()
  })

  it('rejects degraded/unknown status before write RPC across all 4 sensitive scenarios while keeping draft', async () => {
    const guarded = botPermissionParamsForStatus({ ok: true }, { requireBotPermissionMode: true })
    expect('paramsForStatus' in guarded).toBe(true)
    const degradedStatus = { capabilities: [] }
    const supportedStatus = {
      runtimeId: 'rt-1',
      capabilities: [AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY]
    }
    if ('paramsForStatus' in guarded) {
      expect(() => guarded.paramsForStatus(null)).toThrow(/newer Orca server/)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal RuntimeStatus fixture for capability check.
      expect(() => guarded.paramsForStatus(degradedStatus as never)).toThrow(/newer Orca server/)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal RuntimeStatus fixture for capability check.
      expect(guarded.paramsForStatus(supportedStatus as never)).toEqual({ ok: true })
    }

    // Simulate runtime-rpc-call invoking paramsForStatus with a degraded runtime status (0 writes sent).
    let writesSent = 0
    mockCallRuntimeRpc.mockImplementation(async (_target, method, _params, options) => {
      if (method === 'automation.list') {
        return { automations: [] }
      }
      if (options?.paramsForStatus) {
        options.paramsForStatus({ runtimeId: 'rt-old', capabilities: [] })
      }
      writesSent += 1
      return { automation: makeAutomation(BASE_TARGET) }
    })

    // 1. Create with permissionMode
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
          dtstart: Date.UTC(2030, 0, 1, 9, 0)
        },
        DEST,
        { requireBotPermissionMode: true }
      )
    ).rejects.toThrow(/newer Orca server/)
    expect(writesSent).toBe(0)

    // 2, 3, 4. Edit: set/change, clear, and prompt-only edit on existing override/malformed record
    const cases: { saved: AutomationBotTarget; next: AutomationBotTarget; prompt: string }[] = [
      {
        saved: BASE_TARGET,
        next: { ...BASE_TARGET, permissionMode: 'full-access' },
        prompt: 'Old prompt'
      },
      {
        saved: { ...BASE_TARGET, permissionMode: 'full-access' },
        next: BASE_TARGET,
        prompt: 'Old prompt'
      },
      {
        saved: { ...BASE_TARGET, permissionMode: null },
        next: { ...BASE_TARGET, permissionMode: null },
        prompt: 'New prompt'
      }
    ]
    for (const entry of cases) {
      const setEditorNotice = vi.fn()
      const current = makeAutomation(entry.saved)
      const draft = {
        name: 'Nightly',
        prompt: entry.prompt,
        agentId: 'antigravity' as const,
        extraAgentArgs: '',
        bot: entry.next,
        projectId: '',
        workspaceMode: 'existing' as const,
        workspaceId: '',
        baseBranch: '',
        reuseSession: false,
        precheckCommand: '',
        precheckTimeoutSeconds: '60',
        preset: 'daily' as const,
        time: '09:00',
        dayOfWeek: '1',
        customSchedule: '',
        savedSchedule: current.rrule,
        missedRunGraceMinutes: '60',
        scheduleWarning: null,
        eventsOnly: false
      }
      const saveContext = {
        local: {
          draft,
          draftAtOpen: { ...draft, prompt: 'Old prompt', bot: entry.saved },
          editingAutomationId: current.id,
          editingRowKey: null,
          automations: [current],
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
        now: Date.UTC(2030, 0, 1, 9, 0)
      })
      expect(setEditorNotice).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/newer Orca server/) })
      )
      expect(draft.prompt).toBe(entry.prompt)
    }
    expect(writesSent).toBe(0)

    // Fallback updateAutomationForTarget also attaches paramsForStatus (which binds expectedEnvironmentRuntimeId in runtime-rpc-call).
    await expect(
      updateAutomationForTarget(
        makeAutomation(BASE_TARGET),
        { prompt: 'x' },
        { kind: 'environment', environmentId: 'env-1' },
        { requireBotPermissionMode: true }
      )
    ).rejects.toThrow(/newer Orca server/)
    expect(writesSent).toBe(0)
  })

  it('uses DialogContent surface="security" and SecuritySurface without modifying dialog.tsx', () => {
    const dialogSrc = readFileSync(resolve(__dirname, 'AutomationEditorDialog.tsx'), 'utf8')
    const fieldSrc = readFileSync(resolve(__dirname, 'AutomationBotPermissionField.tsx'), 'utf8')
    expect(dialogSrc).toContain("surface={usesSecuritySurface ? 'security' : 'panel'}")
    expect(fieldSrc).toContain('<SecuritySurface>')
  })
})
