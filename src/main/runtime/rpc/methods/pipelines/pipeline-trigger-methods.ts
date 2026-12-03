import { isDeepStrictEqual } from 'node:util'
import {
  EVENT_ONLY_SCHEDULE,
  hasAutomationSchedule
} from '../../../../../shared/automation-event-triggers'
import { pipelineV2Fingerprint } from '../../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import {
  isPipelineV3TriggerTarget,
  PipelineGitHubPrScope,
  refusePipelineTrigger,
  type PipelineAutomationBinding
} from '../../../../../shared/pipelines/pipeline-trigger-contract'
import {
  PIPELINE_TRIGGER_METHODS,
  PIPELINE_V3_TRIGGER_METHODS,
  PipelineTriggerBindParams,
  PipelineTriggerRunParams,
  PipelineV3TriggerBindParams,
  PipelineV3TriggerRunParams
} from '../../../../../shared/rpc-contract/pipeline-trigger-params'
import {
  pipelinePrBot,
  pipelinePrGrant,
  pipelinePrRepositoryRef
} from '../../../../automations/pipeline-pr-admission'
import {
  admitPipelineTrigger,
  canonicalPipelineTriggerTarget,
  pipelineTriggerAdmissionRefusal
} from '../../../pipelines/pipeline-trigger-admission'
import { pipelineTriggerHost, pipelineTriggerRepo } from '../../../pipelines/pipeline-trigger-host'
import { preflightWorkflowTrigger } from '../../../pipelines/v3/workflow-trigger-command'
import { defineMethod, type RpcContext } from '../../core'
import type { z } from 'zod'

async function runTrigger(
  {
    requestId,
    expectedRuntimeId,
    ...target
  }: z.infer<typeof PipelineTriggerRunParams | typeof PipelineV3TriggerRunParams>,
  { runtime, plugin }: RpcContext
) {
  const { definition } = target
  if (plugin) {
    return refusePipelineTrigger('grant_denied')
  }
  if (expectedRuntimeId && runtime.getRuntimeId() !== expectedRuntimeId) {
    return refusePipelineTrigger('unsupported_host')
  }
  const repo = pipelineTriggerRepo(runtime, definition.projectId)
  const host = repo && pipelineTriggerHost(runtime, repo)
  if (!host) {
    return refusePipelineTrigger('unsupported_host')
  }
  return await admitPipelineTrigger(
    host,
    { target, identity: { kind: 'manual', requestId } },
    () => {
      const current = pipelineTriggerRepo(runtime, definition.projectId)
      return current && current.addedAt === repo.addedAt && current.path === repo.path
        ? null
        : 'unsupported_host'
    }
  )
}

async function bindTrigger(
  {
    expectedRuntimeId,
    name,
    requestId,
    source,
    ...input
  }: z.infer<typeof PipelineTriggerBindParams | typeof PipelineV3TriggerBindParams>,
  { runtime, plugin }: RpcContext
) {
  const { definition } = input
  if (plugin) {
    return refusePipelineTrigger('grant_denied')
  }
  if (expectedRuntimeId && runtime.getRuntimeId() !== expectedRuntimeId) {
    return refusePipelineTrigger('unsupported_host')
  }
  const repo = pipelineTriggerRepo(runtime, definition.projectId)
  if (!repo || !pipelineTriggerHost(runtime, repo)) {
    return refusePipelineTrigger('unsupported_host')
  }
  let target
  try {
    target = canonicalPipelineTriggerTarget(input)
  } catch (error) {
    const code = pipelineTriggerAdmissionRefusal(error)
    if (code) {
      return refusePipelineTrigger(code)
    }
    throw error
  }
  const creationKey = `pipeline-trigger:${pipelineV2Fingerprint([definition.projectId, requestId])}`
  const bindingDigest = pipelineV2Fingerprint({ ...target, name, source })
  const current = runtime
    .requireStore()
    .listAutomations?.()
    .find((row) => row.creationKey === creationKey)
  if (current) {
    return current.pipelineTrigger?.bindingDigest === bindingDigest &&
      current.pipelineTrigger.repoAddedAt === repo.addedAt
      ? { status: 'bound' as const, automationId: current.id }
      : refusePipelineTrigger('request_conflict')
  }
  try {
    const store = runtime.pipelineRuntime.store
    await (isPipelineV3TriggerTarget(target)
      ? preflightWorkflowTrigger(store, target)
      : store.templatesV2.resolve(target.definition))
  } catch (error) {
    const code = pipelineTriggerAdmissionRefusal(error)
    if (code) {
      return refusePipelineTrigger(code)
    }
    throw error
  }
  let binding: PipelineAutomationBinding['source']
  let bot
  let schedule
  if (source.kind === 'schedule') {
    if (!hasAutomationSchedule(source)) {
      return refusePipelineTrigger('unsupported_source')
    }
    binding = { kind: 'schedule' }
    schedule = {
      rrule: source.rrule,
      dtstart: source.dtstart,
      timezone: source.timezone,
      timezoneExplicit: source.timezone !== undefined
    }
  } else {
    const { kind, botId, ...scopeParams } = source
    const scope = PipelineGitHubPrScope.safeParse(scopeParams)
    const cloud = runtime.getConnectorCloud()
    const account = cloud?.signedInAccount()
    if (!scope.success || !account) {
      return refusePipelineTrigger('unsupported_source')
    }
    const grant = await pipelinePrGrant(runtime, repo, scope.data, botId, account)
    if (grant) {
      return refusePipelineTrigger(grant)
    }
    bot = pipelinePrBot(runtime, botId, scope.data)
    if (!bot || cloud?.signedInAccount() !== account) {
      return refusePipelineTrigger('grant_denied')
    }
    binding = { ...scope.data, kind, botId, account, triggerId: creationKey }
    schedule = EVENT_ONLY_SCHEDULE
  }
  if (isPipelineV3TriggerTarget(target)) {
    const latest = pipelineTriggerRepo(runtime, definition.projectId)
    if (latest?.addedAt !== repo.addedAt || latest.path !== repo.path) {
      return refusePipelineTrigger('unsupported_host')
    }
  }
  const pipelineTrigger: PipelineAutomationBinding = {
    ...target,
    bindingDigest,
    repoAddedAt: repo.addedAt,
    source: binding
  }
  const automation = await runtime.createAutomation(
    {
      ...schedule,
      creationKey,
      name,
      prompt:
        'This workflow requires a newer Orca runtime. End this turn without taking any action.',
      agentId: bot?.agent ?? 'codex',
      pipelineTrigger,
      ...(binding.kind === 'github-pr'
        ? {
            bot: { botId: binding.botId, runsIn: 'new' as const, resultsTo: 'none' as const },
            on: [
              {
                id: binding.triggerId,
                source: 'github' as const,
                event: binding.event,
                in: [pipelinePrRepositoryRef(binding)]
              }
            ]
          }
        : {
            repo: `id:${definition.projectId}`,
            workspaceMode: 'new_per_run' as const,
            setupDecision: 'skip' as const
          })
    },
    { selector: { kind: 'self' } }
  )
  return isDeepStrictEqual(automation.pipelineTrigger, pipelineTrigger)
    ? { status: 'bound' as const, automationId: automation.id }
    : refusePipelineTrigger('request_conflict')
}

export const PIPELINE_TRIGGER_RPC_METHODS = [
  defineMethod({
    name: PIPELINE_TRIGGER_METHODS.run,
    params: PipelineTriggerRunParams,
    permission: 'host-admin',
    handler: runTrigger
  }),
  defineMethod({
    name: PIPELINE_TRIGGER_METHODS.bind,
    params: PipelineTriggerBindParams,
    permission: 'host-admin',
    handler: bindTrigger
  }),
  defineMethod({
    name: PIPELINE_V3_TRIGGER_METHODS.run,
    params: PipelineV3TriggerRunParams,
    permission: 'host-admin',
    handler: runTrigger
  }),
  defineMethod({
    name: PIPELINE_V3_TRIGGER_METHODS.bind,
    params: PipelineV3TriggerBindParams,
    permission: 'host-admin',
    handler: bindTrigger
  })
] as const
