import type { ConnectorCloudStatus } from '../../shared/bots/connector-cloud-status'
import type { ConnectorCloudFeature } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorReach } from './connector-reach'

export type ConnectorBotListFacts = {
  threadReplies: boolean
  githubEvents2: boolean
  githubWorkflows: boolean
  githubCiFinished: boolean
  connectorStatus: ConnectorCloudStatus
  connectorMessage?: string
  connectorNeedsSignIn?: true
}

export function connectorBotListFacts(
  connectorStatus: ConnectorCloudStatus,
  features: ReadonlySet<string> | null,
  needsSignIn: boolean,
  refusal: string | null
): ConnectorBotListFacts {
  return {
    threadReplies: features?.has('triggers.inThread' satisfies ConnectorCloudFeature) === true,
    // Whether it sends GitHub's newer events and label=, so trigger-options offers only those it does.
    githubEvents2: features?.has('triggers.github2' satisfies ConnectorCloudFeature) === true,
    // Whether it sends github.workflow_finished, so trigger-options offers it only where it does.
    githubWorkflows: features?.has('triggers.workflows' satisfies ConnectorCloudFeature) === true,
    // Whether it sends github.ci_finished, so trigger-options and watch-pr use it only where it does.
    githubCiFinished:
      features?.has('triggers.ci_finished' satisfies ConnectorCloudFeature) === true,
    connectorStatus,
    ...((connectorStatus === 'refused' || connectorStatus === 'needs-sign-in') && refusal
      ? { connectorMessage: refusal }
      : {}),
    ...(needsSignIn || connectorStatus === 'needs-sign-in' ? { connectorNeedsSignIn: true } : {})
  }
}

export function connectorCloudStatus(
  account: string | null,
  needsSignIn: boolean,
  hasClient: boolean,
  reach: Pick<ConnectorReach, 'unauthorized' | 'unreachable' | 'refusal'>
): ConnectorCloudStatus {
  if (!account || needsSignIn) {
    return 'signed-out'
  }
  return !hasClient
    ? 'ok'
    : reach.unauthorized
      ? 'needs-sign-in'
      : reach.unreachable
        ? 'unreachable'
        : reach.refusal
          ? 'refused'
          : 'ok'
}
