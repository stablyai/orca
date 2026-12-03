import type { Automation } from '../../shared/automations/automation-definition'
import { gitHubLinkedAccounts } from '../../shared/connector-bot-github-contract'
import type { ConnectorDelivery } from '../../shared/connectors/connector-cloud-contract'
import {
  PipelineAutomationBinding,
  refusePipelineTrigger,
  type PipelineGitHubPrScope,
  type PipelineTriggerRefusal
} from '../../shared/pipelines/pipeline-trigger-contract'
import type { Repo } from '../../shared/repository/repo-types'
import { withBotsCloudClient } from '../connector-cloud/bots-cloud-client'
import { triggerRunEvent } from '../connector-cloud/connector-triggers'
import { parseGitHubOwnerRepo } from '../github/repositories/github-remote-identity-parsing'
import { readRemoteUrl } from '../git/remotes/remote-url-probe'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { admitPipelineTrigger } from '../runtime/pipelines/pipeline-trigger-admission'
import {
  pipelineTriggerHost,
  pipelineTriggerRepo
} from '../runtime/pipelines/pipeline-trigger-host'
import { pipelineAutomationBindingRefusal } from './pipeline-automation-admission'

type TriggerDelivery = Extract<ConnectorDelivery, { kind: 'trigger' }>

export function pipelinePrRepositoryRef(scope: PipelineGitHubPrScope): string {
  return `github:${scope.installationId}:${scope.repositoryId}`
}

export function pipelinePrBot(
  runtime: OrcaRuntimeService,
  botId: string,
  scope: PipelineGitHubPrScope
) {
  const bot = runtime
    .requireStore()
    .getBots?.()
    .find((entry) => entry.id === botId)
  return runtime.bots.enabled() &&
    bot?.github &&
    !bot.paused &&
    !bot.github.removedInstallationIds?.includes(scope.installationId)
    ? bot
    : null
}

export async function pipelinePrGrant(
  runtime: OrcaRuntimeService,
  repo: Repo,
  scope: PipelineGitHubPrScope,
  botId: string,
  account: string
): Promise<PipelineTriggerRefusal | null> {
  const cloud = runtime.getConnectorCloud()
  const resolve = cloud?.refResolver()
  if (!cloud || !resolve || cloud.signedInAccount() !== account) {
    return 'unsupported_source'
  }
  if (!pipelinePrBot(runtime, botId, scope)) {
    return 'grant_denied'
  }
  const [remote, state, resolved] = await Promise.all([
    readRemoteUrl({ repoPath: repo.path }, 'origin').catch(() => null),
    withBotsCloudClient(cloud, (client) => client.githubState()),
    resolve(botId, 'github', 'place', scope.repository).catch(() => null)
  ])
  const origin = remote ? parseGitHubOwnerRepo(remote) : null
  if (!origin || `${origin.owner}/${origin.repo}`.toLowerCase() !== scope.repository) {
    return 'source_scope_mismatch'
  }
  if (!state.ok || cloud.signedInAccount() !== account) {
    return 'unsupported_source'
  }
  if (resolved?.ref !== pipelinePrRepositoryRef(scope)) {
    return 'source_scope_mismatch'
  }
  const installation = state.value.installations.find(
    (entry) => entry.installationId === scope.installationId
  )
  const repoGranted =
    installation?.repositories === null
      ? installation.accountLogin.toLowerCase() === origin.owner.toLowerCase()
      : installation?.repositories.some(
          (entry) => entry.fullName.toLowerCase() === scope.repository
        )
  return repoGranted &&
    gitHubLinkedAccounts(state.value).some((entry) =>
      entry.installations.includes(scope.installationId)
    )
    ? null
    : 'grant_denied'
}

export async function runPipelinePrDelivery(
  runtime: OrcaRuntimeService,
  automation: Automation,
  delivery: TriggerDelivery,
  deliveryAccount: string | undefined
) {
  const parsed = PipelineAutomationBinding.safeParse(automation.pipelineTrigger)
  if (!parsed.success || parsed.data.source.kind !== 'github-pr') {
    return refusePipelineTrigger('unsupported_source')
  }
  const binding = parsed.data
  const source = parsed.data.source
  if (deliveryAccount !== source.account) {
    return refusePipelineTrigger('grant_denied')
  }
  const repo = pipelineTriggerRepo(runtime, binding.definition.projectId)
  if (!repo) {
    return refusePipelineTrigger('unsupported_host')
  }
  const authorize = (): PipelineTriggerRefusal | null => {
    const denied = pipelineAutomationBindingRefusal(runtime, automation, binding)
    if (denied) {
      return denied
    }
    return runtime.getConnectorCloud()?.signedInAccount() === source.account &&
      pipelinePrBot(runtime, source.botId, source)
      ? null
      : 'grant_denied'
  }
  const denied = authorize()
  if (denied) {
    return refusePipelineTrigger(denied)
  }
  const verified = pipelinePrDeliveryIdentity(automation, source, delivery)
  if (verified.status === 'refused') {
    return verified
  }
  const grant = await pipelinePrGrant(runtime, repo, source, source.botId, source.account)
  if (grant) {
    return refusePipelineTrigger(grant)
  }
  const host = pipelineTriggerHost(runtime, repo)
  const { source: _source, bindingDigest: _digest, repoAddedAt: _addedAt, ...target } = binding
  return host
    ? await admitPipelineTrigger(
        host,
        {
          target,
          identity: verified.identity,
          deliveryId: delivery.deliveryId
        },
        authorize
      )
    : refusePipelineTrigger('unsupported_host')
}

export function pipelinePrDeliveryIdentity(
  automation: Automation,
  source: Extract<PipelineAutomationBinding['source'], { kind: 'github-pr' }>,
  delivery: TriggerDelivery
) {
  const event = triggerRunEvent([automation], [{ id: source.botId }], delivery)
  const rule = automation.on?.find((entry) => entry.id === source.triggerId)
  if (
    !event ||
    event.source !== 'github' ||
    event.event !== source.event ||
    event.triggerId !== source.triggerId ||
    delivery.inThread ||
    delivery.event.fromOwner ||
    automation.bot?.resultsTo !== 'none' ||
    rule?.source !== 'github' ||
    rule.fromOwner ||
    rule.in?.length !== 1 ||
    rule.in[0] !== pipelinePrRepositoryRef(source)
  ) {
    return { status: 'refused' as const, code: 'unsupported_source' as const }
  }
  if (!delivery.event.pr) {
    return { status: 'refused' as const, code: 'unsupported_source' as const }
  }
  const { number, repoId, headSha } = delivery.event.pr
  const ref = `${pipelinePrRepositoryRef(source)}:${number}`
  const legacyRef = `${source.repository}#${number}`
  const conversation = delivery.conversation.externalId
  if (
    delivery.conversation.source !== 'github' ||
    (conversation !== ref && conversation.toLowerCase() !== legacyRef) ||
    repoId !== source.repositoryId ||
    event.occurredAt < automation.createdAt
  ) {
    return { status: 'refused' as const, code: 'source_scope_mismatch' as const }
  }
  return {
    status: 'verified' as const,
    identity: {
      kind: 'github-pr' as const,
      automationId: automation.id,
      ref,
      eventKey: event.key,
      event: event.event,
      occurredAt: event.occurredAt,
      headSha
    }
  }
}
