import { describe, expect, it, vi } from 'vitest'
import type {
  Automation,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import { EVENT_ONLY_SCHEDULE } from '../../../../../shared/automation-event-triggers'
import { AUTOMATION_COMMAND_SPECS } from '../../../../../cli/specs/automations'
import { parseArgs, validateCommandAndFlags } from '../../../../../cli/arguments/args'
import { assertNoCliPermissionModeFlag } from '../../../../../cli/automations/automation-bot-create'
import { desktopRuntimeCaller } from '../../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { deleteAutomationRecordingCancelledWait } from '../../../../bots/bot-wait-cancel'
import { migrateBotAutomationPlaces } from '../../../../automations/bot-automation-ref-migration'
import { resolveAutomationRunTarget } from '../../../../automations/ownership/run-target-resolution'
import { mergeAutomationUpdate } from '../../../../persistence/scheduling-automations/automation-definition-update'
import type { AutomationDefinitionOperations } from '../../../../persistence/scheduling-automations/automation-definition-operations'
import { RuntimeAutomationController } from '../../../integrations/automations/runtime-automation-controller'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { callerScopeOf } from '../../server/pairing/device-principal'
import type { DeviceEntry } from '../../server/pairing/device-entry'
import { AUTOMATION_METHODS } from './automations'

const SCHEDULED_AT = Date.UTC(2030, 0, 1, 9, 0)

function makeBot(id = 'bot-1', agent: Bot['agent'] = 'antigravity'): Bot {
  return {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent,
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Nightly',
    prompt: 'Run checks',
    precheck: null,
    agentId: 'antigravity',
    bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'folder:fw-bot-1',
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
    updatedAt: 1,
    ...overrides
  }
}

function makeDevice(
  fields: Pick<DeviceEntry, 'deviceId' | 'scope' | 'grants' | 'parentDeviceId'>
): DeviceEntry {
  return { name: fields.deviceId, token: 't', pairedAt: 1, lastSeenAt: 1, ...fields }
}

function createHarness(initial: Automation[] = []) {
  const rows = new Map(initial.map((entry) => [entry.id, entry]))
  const ops = (): AutomationDefinitionOperations => {
    const raw = {
      state: { automations: [...rows.values()], repos: [], projectHostSetups: [], sshTargets: [] },
      storageAuthority: 'desktop',
      flush: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: In-memory AutomationDefinitionOperations stub for mergeAutomationUpdate.
    return raw as unknown as AutomationDefinitionOperations
  }
  const runtimeFields = {
    getRuntimeId: () => 'rt-1',
    validateAuthToken: (token: string) => token === 'tok',
    bots: { list: () => [makeBot('bot-1'), makeBot('bot-2')], update: vi.fn() },
    botItems: { waitEnded: vi.fn() },
    automationOwnerPrecondition: () => null,
    showAutomation: (id: string) => {
      const found = rows.get(id)
      if (!found) {
        throw new Error('Automation not found.')
      }
      return found
    },
    createAutomation: vi.fn(async (input: Partial<Automation>) => {
      const created = makeAutomation({
        id: `auto-${rows.size + 1}`,
        name: String(input.name ?? ''),
        prompt: String(input.prompt ?? ''),
        bot: input.bot,
        dtstart: Number(input.dtstart ?? SCHEDULED_AT),
        on: input.on,
        once: input.once
      })
      rows.set(created.id, created)
      return created
    }),
    updateAutomation: vi.fn(
      async (
        id: string,
        updates: AutomationUpdateInput,
        options?: Parameters<typeof mergeAutomationUpdate>[3]
      ) => {
        const current = rows.get(id)!
        options?.beforeWrite?.(current)
        const next = mergeAutomationUpdate(ops(), current, updates, options)
        rows.set(id, next)
        return next
      }
    ),
    deleteAutomation: vi.fn(async (id: string) => {
      rows.delete(id)
      return { removed: true, id }
    }),
    listAutomationRuns: () => [],
    inAutomationLane: async <T>(_id: string, fn: () => Promise<T>) => await fn(),
    runAutomationNow: vi.fn(
      async (id: string, _owner, _startedBy, beforeRun?: (a: Automation) => void) => {
        beforeRun?.(rows.get(id)!)
        return { id: 'run-1', automationId: id, status: 'dispatched' }
      }
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal OrcaRuntimeService stub for RpcDispatcher automation tests.
  const runtime = runtimeFields as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  return { dispatcher, runtime, rows }
}

const CREATE_PARAMS = {
  name: 'Nightly',
  prompt: 'Run checks',
  agentId: 'antigravity',
  bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: 'full-access' },
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: SCHEDULED_AT
}

describe('automation-permission-access', () => {
  it('allows local desktop, direct phone (mobile scope), and paired desktop; refuses all non-owner callers', async () => {
    const { dispatcher } = createHarness()
    const directPhoneScope = callerScopeOf(makeDevice({ deviceId: 'phone-1', scope: 'mobile' }))
    expect(directPhoneScope).toEqual({ kind: 'mobile', delegated: false })
    const pairedDesktopScope = callerScopeOf(
      makeDevice({ deviceId: 'desk-1', scope: 'runtime', grants: [] })
    )
    const delegatedPhoneScope = callerScopeOf(
      makeDevice({ deviceId: 'phone-2', scope: 'mobile', parentDeviceId: 'desk-1' })
    )
    const browserScope = callerScopeOf(
      makeDevice({ deviceId: 'web-1', scope: 'runtime', grants: [] }),
      true
    )

    const allowed = [
      desktopRuntimeCaller('automation.create'),
      {
        caller: { kind: 'paired-device' as const, deviceId: 'phone-1' },
        callerScope: directPhoneScope
      },
      {
        caller: { kind: 'paired-device' as const, deviceId: 'desk-1' },
        callerScope: pairedDesktopScope,
        clientKind: 'runtime' as const
      }
    ]
    for (const options of allowed) {
      const res = await dispatcher.dispatch(
        { id: '1', authToken: 'tok', method: 'automation.create', params: CREATE_PARAMS },
        options
      )
      expect(res.ok).toBe(true)
    }

    const refused = [
      { clientKind: 'runtime' as const }, // missing caller
      { caller: { kind: 'local-cli' as const } },
      {
        caller: { kind: 'paired-device' as const, deviceId: 'desk-1', agent: true as const },
        callerScope: pairedDesktopScope,
        clientKind: 'runtime' as const
      },
      { ...desktopRuntimeCaller('automation.create'), plugin: { key: 'p1', name: 'P1' } },
      {
        caller: { kind: 'paired-device' as const, deviceId: 'mate-1' },
        callerScope: {
          kind: 'bot-share' as const,
          botId: 'bot-1',
          accountId: 'acc-1',
          workspaceTier: true as const
        }
      },
      {
        caller: { kind: 'paired-device' as const, deviceId: 'phone-2' },
        pairedDeviceParentId: 'desk-1',
        callerScope: delegatedPhoneScope
      },
      {
        caller: { kind: 'paired-device' as const, deviceId: 'web-1' },
        callerScope: browserScope,
        clientKind: 'runtime' as const
      }
    ]
    for (const options of refused) {
      const res = await dispatcher.dispatch(
        { id: '2', authToken: 'tok', method: 'automation.create', params: CREATE_PARAMS },
        options
      )
      expect(res.ok).toBe(false)
    }
  })

  it('enforces eligibility on create/update, requires explicit clear before transitions, and clears on bot switch', async () => {
    const owner = desktopRuntimeCaller('automation.update')
    const protectedAuto = makeAutomation({
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: 'full-access' }
    })
    const { dispatcher, rows } = createHarness([protectedAuto])

    const createEvent = await dispatcher.dispatch(
      {
        id: 'c1',
        authToken: 'tok',
        method: 'automation.create',
        params: {
          ...CREATE_PARAMS,
          on: [{ id: 't1', source: 'slack', event: 'message' }]
        }
      },
      desktopRuntimeCaller('automation.create')
    )
    expect(createEvent.ok).toBe(false)

    // Transition to chat, event-only, or adding events without explicit clear is refused.
    for (const updates of [
      { bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' } },
      { dtstart: EVENT_ONLY_SCHEDULE.dtstart, rrule: EVENT_ONLY_SCHEDULE.rrule },
      { on: [{ id: 't1', source: 'slack', event: 'message' }] }
    ]) {
      const res = await dispatcher.dispatch(
        {
          id: 'u1',
          authToken: 'tok',
          method: 'automation.update',
          params: { id: 'auto-1', updates }
        },
        owner
      )
      expect(res.ok).toBe(false)
    }

    // Switching bot while still sending a non-null permissionMode is refused so old authorization never carries over.
    const switchWithCarry = await dispatcher.dispatch(
      {
        id: 'u2-carry',
        authToken: 'tok',
        method: 'automation.update',
        params: {
          id: 'auto-1',
          updates: {
            bot: { botId: 'bot-2', runsIn: 'new', resultsTo: 'chat', permissionMode: 'full-access' }
          }
        }
      },
      owner
    )
    expect(switchWithCarry.ok).toBe(false)
    expect(rows.get('auto-1')!.bot!.botId).toBe('bot-1')

    // Switching bot with omitted permissionMode or explicit null succeeds and clears old permission.
    const switched = await dispatcher.dispatch(
      {
        id: 'u2',
        authToken: 'tok',
        method: 'automation.update',
        params: {
          id: 'auto-1',
          updates: { bot: { botId: 'bot-2', runsIn: 'new', resultsTo: 'chat' } }
        }
      },
      owner
    )
    expect(switched.ok).toBe(true)
    expect(Object.hasOwn(rows.get('auto-1')!.bot!, 'permissionMode')).toBe(false)

    // Already-ineligible stored protected record (chat + full-access) cannot edit prompt or enable while keeping override.
    const legacyIneligible = makeAutomation({
      id: 'auto-ineligible',
      enabled: false,
      bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat', permissionMode: 'full-access' }
    })
    rows.set(legacyIneligible.id, legacyIneligible)
    for (const updates of [{ prompt: 'mutated prompt' }, { enabled: true }]) {
      const refusedEdit = await dispatcher.dispatch(
        {
          id: 'u-ineligible',
          authToken: 'tok',
          method: 'automation.update',
          params: { id: 'auto-ineligible', updates }
        },
        owner
      )
      expect(refusedEdit.ok).toBe(false)
    }
    // Switching bot with explicit null on a protected record clears old permission.
    const clearIneligible = await dispatcher.dispatch(
      {
        id: 'u-ineligible-clear',
        authToken: 'tok',
        method: 'automation.update',
        params: {
          id: 'auto-ineligible',
          updates: {
            bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat', permissionMode: null },
            prompt: 'cleared prompt'
          }
        }
      },
      owner
    )
    expect(clearIneligible.ok).toBe(true)
    expect(Object.hasOwn(rows.get('auto-ineligible')!.bot!, 'permissionMode')).toBe(false)

    // Fixing an ineligible record back to scheduled runsIn: 'new' also succeeds.
    rows.set('auto-fix-eligible', {
      ...legacyIneligible,
      id: 'auto-fix-eligible'
    })
    const fixedToNew = await dispatcher.dispatch(
      {
        id: 'u-ineligible-fix',
        authToken: 'tok',
        method: 'automation.update',
        params: {
          id: 'auto-fix-eligible',
          updates: {
            bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
          }
        }
      },
      owner
    )
    expect(fixedToNew.ok).toBe(true)
    expect(rows.get('auto-fix-eligible')!.bot!.permissionMode).toBe('full-access')

    // Explicit runsIn: null + ask is refused while unfixed, and succeeds when repaired to runsIn: 'new' preserving 'ask'.
    const rawNullRunsInBot: unknown = {
      botId: 'bot-1',
      runsIn: null,
      resultsTo: 'chat',
      permissionMode: 'ask'
    }
    const nullRunsInRecord = makeAutomation({
      id: 'auto-null-runsin',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates corrupted stored target with explicit runsIn: null.
      bot: rawNullRunsInBot as Automation['bot']
    })
    rows.set(nullRunsInRecord.id, nullRunsInRecord)
    const noopOnNullRunsIn = await dispatcher.dispatch(
      {
        id: 'u-null-noop',
        authToken: 'tok',
        method: 'automation.update',
        params: { id: 'auto-null-runsin', updates: {} }
      },
      owner
    )
    expect(noopOnNullRunsIn.ok).toBe(false)
    const repairNullRunsIn = await dispatcher.dispatch(
      {
        id: 'u-null-repair',
        authToken: 'tok',
        method: 'automation.update',
        params: {
          id: 'auto-null-runsin',
          updates: {
            bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: 'ask' }
          }
        }
      },
      owner
    )
    expect(repairNullRunsIn.ok).toBe(true)
    expect(rows.get('auto-null-runsin')!.bot).toMatchObject({
      botId: 'bot-1',
      runsIn: 'new',
      permissionMode: 'ask'
    })
  })

  it('preserves stored null across internal ref migration and clears only on explicit owner clear', async () => {
    const piBot = makeBot('bot-1', 'pi')
    const stored = makeAutomation({
      agentId: 'pi',
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: { channel: '#ops' }, permissionMode: null }
    })
    const { dispatcher, runtime, rows } = createHarness([stored])

    // Internal place-ref migration copies `{ ...bot, resultsTo }` without owner clear authorization.
    await migrateBotAutomationPlaces(
      {
        list: () => [...rows.values()],
        update: (id, patch, unchangedSince) =>
          runtime.updateAutomation(id, patch, { unchangedSince })
      },
      async () => ({ ref: 'slack:T1:C1', key: 'C1', label: '#ops' })
    )
    expect(rows.get('auto-1')!.bot!.permissionMode).toBeNull()
    const piStoreFields = {
      getSettings: () => ({ botsEnabled: true }),
      getBots: () => [piBot],
      getFolderWorkspaces: () => [{ id: 'fw-bot-1', folderPath: '/tmp/bots/bot-1' }]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal store stub for resolveAutomationRunTarget.
    const piStore = piStoreFields as unknown as Parameters<typeof resolveAutomationRunTarget>[0]
    expect(resolveAutomationRunTarget(piStore, rows.get('auto-1')!)).toMatchObject({
      ok: false,
      errorCode: 'botPermissionModeInvalid'
    })

    // Explicit owner clear removes the key and restores inheritance.
    const cleared = await dispatcher.dispatch(
      {
        id: 'u3',
        authToken: 'tok',
        method: 'automation.update',
        params: {
          id: 'auto-1',
          updates: {
            bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: null }
          }
        }
      },
      desktopRuntimeCaller('automation.update')
    )
    expect(cleared.ok).toBe(true)
    expect(Object.hasOwn(rows.get('auto-1')!.bot!, 'permissionMode')).toBe(false)
  })

  it('rechecks protection inside delete lane and runNow critical sections and rejects CLI --permission-mode', async () => {
    let record = makeAutomation()
    let releaseLane!: () => void
    const laneGate = new Promise<void>((resolve) => {
      releaseLane = resolve
    })
    const deleteRuntime = {
      showAutomation: () => record,
      listAutomationRuns: () => [],
      deleteAutomation: vi.fn(async (id: string) => ({ removed: true, id })),
      bots: { update: vi.fn() },
      botItems: { waitEnded: vi.fn() },
      inAutomationLane: async <T>(_id: string, fn: () => Promise<T>) => {
        await laneGate
        return await fn()
      }
    }
    const deleting = deleteAutomationRecordingCancelledWait(
      deleteRuntime,
      'auto-1',
      undefined,
      () => {
        if (record.bot && Object.hasOwn(record.bot, 'permissionMode')) {
          throw new Error('owner_only')
        }
      }
    )
    // Record gains a permission override while queued behind the lane.
    record = makeAutomation({
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', permissionMode: 'full-access' }
    })
    releaseLane()
    await expect(deleting).rejects.toThrow('owner_only')
    expect(deleteRuntime.deleteAutomation).not.toHaveBeenCalled()

    // runNow critical section rechecks latest record inside fence.
    const rawStore = { listAutomations: () => [record] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal RuntimeStore stub for runNow fence recheck.
    const controller = new RuntimeAutomationController(rawStore as never, {
      showRepo: vi.fn(),
      showManagedWorktree: vi.fn()
    })
    const triggerRunNow = vi.fn()
    const fakeService = { runNow: triggerRunNow }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal AutomationService stub to verify runNow is never invoked.
    controller.setService(fakeService as never)
    await expect(
      controller.runNow('auto-1', undefined, undefined, (latest) => {
        if (latest.bot && Object.hasOwn(latest.bot, 'permissionMode')) {
          throw new Error('owner_only_run')
        }
      })
    ).rejects.toThrow('owner_only_run')
    expect(triggerRunNow).not.toHaveBeenCalled()

    // CLI refuses --permission-mode before any write RPC.
    const parsed = parseArgs(
      ['automations', 'create', '--bot', 'ops', '--permission-mode', 'full-access'],
      undefined,
      AUTOMATION_COMMAND_SPECS
    )
    expect(() => validateCommandAndFlags(AUTOMATION_COMMAND_SPECS, parsed)).toThrow(/Orca app/)
    expect(() =>
      assertNoCliPermissionModeFlag(new Map([['permission-mode', 'full-access']]))
    ).toThrow(/Orca app/)
  })
})
