import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runDueAutomations } from '../../automations/automation-due-runs'
import type { AutomationTriggerRunContext } from '../../automations/automation-trigger-runs'
import { pipelinePrDeliveryIdentity } from '../../automations/pipeline-pr-admission'
import { dispatchDelivery } from '../../connector-cloud/connector-deliveries'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import {
  createAutomationRun,
  updateAutomationRun
} from '../../persistence/scheduling-automations/automation-run-operations'
import { advanceAutomationNextRun } from '../../persistence/scheduling-automations/automation-schedule-operations'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import {
  isPipelineV3TriggerTarget,
  type PipelineTriggerTarget
} from '../../../shared/pipelines/pipeline-trigger-contract'
import { pipelineV2TemplateFixture } from '../../../shared/pipelines/v2/pipeline-v2.test-fixture'
import {
  admitPipelineTrigger,
  type PipelineTriggerAdmissionPort
} from './pipeline-trigger-admission'
import { PipelineTriggerJournal, type PipelineTriggerRequest } from './pipeline-trigger-journal'
import { PipelineStore } from './pipeline-store'
import { openPipelineStoreFile } from './pipeline-store-file'
import { admitPipelineV2 } from './v2/pipeline-v2-admission'
import { bindAdmittedPipelineV2 } from './v2/pipeline-v2-admitted-run'

const now = Date.UTC(2026, 10, 27, 12)
const project = { id: 'project-1', path: '/fixture', kind: 'git', hostId: 'local' }
const github = {
  kind: 'github-pr',
  event: 'pr_opened',
  botId: 'fixture-bot',
  triggerId: 'fixture-rule',
  account: 'fixture-account',
  repository: 'example/code',
  repositoryId: '222',
  installationId: '111'
} as const

function automation(target: PipelineTriggerTarget): Automation {
  return {
    id: 'fixture-automation',
    name: 'Fixture',
    prompt: '',
    precheck: null,
    agentId: 'codex',
    projectId: project.id,
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    setupDecision: 'skip',
    reuseSession: false,
    timezone: 'UTC',
    timezoneExplicit: true,
    rrule: 'FREQ=DAILY;BYHOUR=12;BYMINUTE=0',
    dtstart: now - 86400000,
    enabled: true,
    nextRunAt: now,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 1,
    createdAt: now - 86400000,
    updatedAt: now - 86400000,
    pipelineTrigger: {
      ...target,
      repoAddedAt: 0,
      bindingDigest: 'd'.repeat(64),
      source: { kind: 'schedule' }
    }
  }
}

function unexpected(): never {
  throw new Error('The fixture reached ordinary automation launch')
}

it('retains exact workflow admission across schedule replay, provider redelivery and a lost reply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-workflow-triggers-'))
  const file = join(dir, 'runs.sqlite')
  let store: PipelineStore
  let db: ReturnType<typeof openPipelineStoreFile>
  let journal: PipelineTriggerJournal
  const open = () => {
    store = new PipelineStore(file)
    db = openPipelineStoreFile(file)
    journal = new PipelineTriggerJournal(db)
  }
  const close = () => {
    db.close()
    store.close()
  }
  open()
  try {
    const template = pipelineV2TemplateFixture()
    const saved = store!.templatesV2.saveDraft({
      requestId: 'save',
      projectId: project.id,
      expectedRevision: 0,
      draft: template
    })
    const { definition } = store!.templatesV2.publish({
      requestId: 'publish',
      projectId: project.id,
      draftId: template.id,
      expectedRevision: saved.revision
    })
    const target: PipelineTriggerTarget = {
      definition: {
        engineVersion: 2,
        projectId: definition.projectId,
        id: definition.id,
        version: definition.version,
        digest: definition.digest
      },
      inputs: { task: 'Inspect the fixture' }
    }
    const starts: string[] = []
    const port: PipelineTriggerAdmissionPort = {
      journal: {
        reserve: async (request) => journal.reserve(request),
        settle: async (admissionId, result) => journal.settle(admissionId, result)
      },
      start: async (request, admissionId) => {
        if (isPipelineV3TriggerTarget(request.target)) {
          throw new Error('The legacy fixture only admits schema 2')
        }
        starts.push(admissionId)
        if (request.identity.kind === 'manual' && request.identity.requestId === 'unknown') {
          throw new Error('fixture_transport_lost_before_commit')
        }
        await admitPipelineV2(
          {
            store,
            project,
            launch: {
              settings: { agentPermissionDefault: 'own' },
              chatSupport: async () => ({ supported: true }),
              catalog: async () => ({
                origin: 'probe',
                fetchedAt: 1,
                models: [
                  {
                    id: 'fixture-model-a',
                    label: 'Fixture A',
                    isDefault: true,
                    defaultEffort: 'high',
                    efforts: [{ value: 'high', label: 'High' }]
                  }
                ]
              })
            }
          },
          request.target.definition,
          request.target.inputs.task,
          admissionId,
          request
        )
        const run = await bindAdmittedPipelineV2(
          store,
          {
            id: admissionId,
            instanceId: admissionId,
            repoId: project.id,
            path: project.path
          },
          request.target.definition,
          request.target.inputs.task,
          admissionId,
          {
            sourceRevision: async () => 'b'.repeat(64),
            commit: async () => 'a'.repeat(40)
          }
        )
        store.completeCreationV2(admissionId, run.id)
        return run.id
      },
      lookup: async (_request, runId) => store.hasV2(runId)
    }

    const scheduled = automation(target)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scheduler and history operations use only these two collections.
    const state = { automations: [scheduled], automationRuns: [] } as unknown as PersistedState
    const history = {
      state,
      flush: () => {},
      recordManualRun: unexpected,
      getWorkspaceDisplayName: () => null
    }
    const scheduler: AutomationTriggerRunContext = {
      store: {
        listAutomations: () => state.automations,
        listAutomationRuns: () => state.automationRuns,
        getAutomationScheduleSpreadMs: () => 0,
        getLatestAutomationOccurrence: () => now
      },
      runs: {
        createRun: async (entry, time, trigger, event?: AutomationRunEvent, id?: string) =>
          createAutomationRun(history, entry, time, trigger, event, id),
        updateRun: async (result) => updateAutomationRun(history, result),
        advanceNextRun: async (id, time) =>
          advanceAutomationNextRun(state, () => {}, id, 'desktop', time),
        commitRun: unexpected,
        repeatSkip: unexpected,
        foldEvent: unexpected
      },
      wakeGateDelayMs: 0,
      inLane: async (_id, work) => work(),
      resolveTarget: unexpected,
      describeRefusal: unexpected,
      dispatch: unexpected,
      launch: unexpected,
      once: null,
      admitScheduledPipeline: (entry, scheduledFor) =>
        admitPipelineTrigger(
          port,
          {
            target,
            identity: { kind: 'schedule', automationId: entry.id, scheduledFor }
          },
          () => null
        )
    }
    const tick = () =>
      runDueAutomations({
        ctx: scheduler,
        now,
        isActive: () => true,
        captureTarget: (entry) => entry
      })
    await tick()
    const scheduledRun = state.automationRuns[0]?.pipelineRunId
    expect(scheduledRun).toMatch(/^v2:[a-f0-9]{48}$/)

    const prAutomation: Automation = {
      ...scheduled,
      id: 'fixture-pr',
      bot: { botId: github.botId, runsIn: 'new', resultsTo: 'none' },
      on: [{ id: github.triggerId, source: 'github', event: github.event, in: ['github:111:222'] }]
    }
    const delivery = {
      kind: 'trigger',
      expiresAt: now + 60000,
      deliveryId: 'delivery-1',
      automationId: prAutomation.id,
      triggerId: github.triggerId,
      botId: github.botId,
      conversation: { source: 'github', externalId: 'example/code#17' },
      event: {
        key: 'opened-17',
        actorId: '444',
        occurredAt: now,
        pr: { repoId: '222', number: 17, headRef: 'fixture', headSha: 'a'.repeat(40) }
      }
    }
    const seam = fakeSeam()
    const machine = fakeMachine(() => seam)
    const observed: string[] = []
    let loseReply = true
    machine.runTrigger = async (verified) => {
      const event = pipelinePrDeliveryIdentity(prAutomation, github, verified)
      if (event.status === 'refused') {
        throw new Error(event.code)
      }
      const result = await admitPipelineTrigger(
        loseReply ? { ...port, journal: { ...port.journal, settle: unexpected } } : port,
        { target, identity: event.identity, deliveryId: verified.deliveryId },
        () => null
      )
      if (result.status === 'refused') {
        throw new Error(result.code)
      }
      observed.push(result.runId)
      return true
    }
    const deliver = (raw: unknown) =>
      dispatchDelivery(seam.seam, machine.conversationHost(), machine, raw, () => 60_000)?.done
    expect(await deliver(delivery)).toMatchObject({ outcome: 'refused' })
    const committedPr = store!.listV2().find((run) => run.id !== scheduledRun)?.id
    expect(committedPr).toMatch(/^v2:[a-f0-9]{48}$/)

    const unknown: PipelineTriggerRequest = {
      target,
      identity: { kind: 'manual', requestId: 'unknown' }
    }
    const pending = await admitPipelineTrigger(port, unknown, () => null)
    expect(pending).toMatchObject({ status: 'reconciliation_required' })
    close()
    open()
    loseReply = false
    state.automations = [scheduled]
    state.automationRuns = []
    await tick()
    expect(state.automationRuns[0]?.pipelineRunId).toBe(scheduledRun)
    expect(await deliver(delivery)).toEqual({ outcome: 'accepted' })
    expect(await deliver({ ...delivery, deliveryId: 'delivery-2' })).toEqual({
      outcome: 'accepted'
    })
    expect(observed).toEqual([committedPr, committedPr])
    expect(
      await deliver({ ...delivery, event: { ...delivery.event, key: 'other-event' } })
    ).toEqual({ outcome: 'refused', reason: 'request_conflict' })
    expect(
      await deliver({ ...delivery, event: { key: 'missing-pr', actorId: '1', occurredAt: now } })
    ).toEqual({ outcome: 'refused', reason: 'unsupported_source' })
    expect(await admitPipelineTrigger(port, unknown, () => null)).toEqual(pending)
    const manual: PipelineTriggerRequest = {
      target,
      identity: { kind: 'manual', requestId: 'manual' }
    }
    const admitted = await admitPipelineTrigger(port, manual, () => null)
    expect(admitted).toMatchObject({ status: 'admitted' })
    expect(await admitPipelineTrigger(port, manual, () => null)).toEqual(admitted)
    expect(
      await admitPipelineTrigger(
        port,
        { ...manual, target: { ...target, inputs: { task: 'Changed input' } } },
        () => null
      )
    ).toEqual({ status: 'refused', code: 'request_conflict' })
    expect(await admitPipelineTrigger(port, manual, () => 'grant_denied')).toEqual({
      status: 'refused',
      code: 'grant_denied'
    })
    store!.templatesV2.setEnabled({
      ...target.definition,
      requestId: 'disable',
      enabled: false
    })
    expect(
      await admitPipelineTrigger(
        port,
        { target, identity: { kind: 'manual', requestId: 'new' } },
        () => null
      )
    ).toEqual({ status: 'refused', code: 'definition_unavailable' })
    expect(await admitPipelineTrigger(port, manual, () => null)).toEqual(admitted)
    expect(starts).toHaveLength(5)
    expect(store!.listV2()).toHaveLength(3)
  } finally {
    close()
    rmSync(dir, { recursive: true, force: true })
  }
})
