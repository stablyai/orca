import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { JIRA_IMAGE_CAPABILITY } from '../../../../shared/jira/jira-attachment-image'
import { migrateLegacyJiraImages } from './runtime-jira-image-cache'
import type {
  JiraComment,
  JiraIssue,
  JiraIssueUpdate,
  JiraMutationResult,
  JiraPriority,
  JiraTransition
} from '../../../../shared/jira/jira-types'
import type { JiraCommentResult } from '../../../../shared/rpc-contract/jira/jira-rpc-results'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  assertRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from '../rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { callRememberedRuntimeWrite } from '../rpc/calls/remembered-runtime-write'
import { JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY } from '../../../../shared/jira/jira-agent-capability'
import { JIRA_TRANSITION_FIELDS_RUNTIME_CAPABILITY } from '../../../../shared/jira/jira-detail-capabilities'
import { RuntimeRpcCallError } from '../rpc/calls/runtime-rpc-result'
import { readRuntimeJiraPayload } from './runtime-jira-payload-stream'
import { translate } from '@/i18n/i18n'

async function readRemoteJiraPayload<Method extends 'jira.getIssue' | 'jira.issueComments'>(
  target: { kind: 'environment'; environmentId: string },
  streamMethod: `${Method}Stream`,
  fallbackMethod: Method,
  args: RpcSendParams<Method>
): Promise<RpcResultByMethod[Method]> {
  try {
    return await readRuntimeJiraPayload<RpcResultByMethod[Method]>(target, streamMethod, args)
  } catch (error) {
    if (!(error instanceof RuntimeRpcCallError) || error.code !== 'method_not_found') {
      throw error
    }
    // Older runtimes lack image streaming but still serve text through the original one-shot method.
    return callRuntimeRpc<RpcResultByMethod[Method]>(target, fallbackMethod, args, {
      timeoutMs: 30_000
    })
  }
}

export async function jiraGetIssueForTarget(
  target: RuntimeClientTarget,
  key: string,
  siteId?: string | null
): Promise<JiraIssue | null> {
  const references =
    target.kind === 'local' ||
    (await runtimeEnvironmentSupportsCapability(target.environmentId, JIRA_IMAGE_CAPABILITY))
  const args = {
    key,
    siteId: siteId ?? undefined,
    ...(references ? { mediaFormat: 'reference' as const } : {})
  }
  const issue =
    target.kind === 'environment'
      ? references
        ? await callRuntimeRpc(target, 'jira.getIssue', args, {
            timeoutMs: 30_000
          })
        : await readRemoteJiraPayload(target, 'jira.getIssueStream', 'jira.getIssue', args)
      : await window.api.jira.getIssue(args)
  return issue
    ? { ...issue, description: migrateLegacyJiraImages(issue.description ?? '', target) }
    : null
}

export async function jiraUpdateIssueForTarget(
  target: RuntimeClientTarget,
  key: string,
  updates: JiraIssueUpdate,
  siteId?: string | null
): Promise<JiraMutationResult> {
  if (
    target.kind === 'environment' &&
    (updates.transitionFields || updates.transitionComment !== undefined)
  ) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      JIRA_TRANSITION_FIELDS_RUNTIME_CAPABILITY,
      translate(
        'auto.runtime.jira.transitionFieldsNeedsUpdate',
        'Update the remote Orca server to submit required transition fields, or complete the transition in Jira.'
      )
    )
  }
  if (updates.labels && updates.labelOperations) {
    const { labels, labelOperations, ...fields } = updates
    // An older host drops label operations without an error, so it gets the whole list.
    const atomic =
      target.kind === 'local' ||
      (await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY
      ))
    updates = { ...fields, ...(atomic ? { labelOperations } : { labels }) }
  }
  const args = { key, updates, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.updateIssue', args, { timeoutMs: 30_000 })
    : window.api.jira.updateIssue(args)
}

export async function jiraAddIssueCommentForTarget(
  target: RuntimeClientTarget,
  key: string,
  body: string,
  siteId?: string | null
): Promise<JiraCommentResult> {
  const args = { key, body, siteId: siteId ?? undefined }
  return target.kind === 'environment'
    ? callRememberedRuntimeWrite(target, 'jira.addIssueComment', args, {
        timeoutMs: 30_000
      })
    : window.api.jira.addIssueComment(args)
}

export async function jiraIssueCommentsForTarget(
  target: RuntimeClientTarget,
  key: string,
  siteId?: string | null
): Promise<JiraComment[]> {
  const references =
    target.kind === 'local' ||
    (await runtimeEnvironmentSupportsCapability(target.environmentId, JIRA_IMAGE_CAPABILITY))
  const args = {
    key,
    siteId: siteId ?? undefined,
    strict: true,
    ...(references ? { mediaFormat: 'reference' as const } : {})
  }
  const comments =
    target.kind === 'environment'
      ? references
        ? await callRuntimeRpc(target, 'jira.issueComments', args, {
            timeoutMs: 30_000
          })
        : await readRemoteJiraPayload(
            target,
            'jira.issueCommentsStream',
            'jira.issueComments',
            args
          )
      : await window.api.jira.issueComments(args)
  return comments.map((comment) => ({
    ...comment,
    body: migrateLegacyJiraImages(comment.body, target)
  }))
}

export async function jiraListPrioritiesForTarget(
  target: RuntimeClientTarget,
  siteId?: string | null
): Promise<JiraPriority[]> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.listPriorities', siteId ? { siteId } : undefined, {
        timeoutMs: 30_000
      })
    : window.api.jira.listPriorities(siteId ? { siteId } : undefined)
}

export async function jiraListTransitionsForTarget(
  target: RuntimeClientTarget,
  key: string,
  siteId?: string | null
): Promise<JiraTransition[]> {
  const args = { key, siteId: siteId ?? undefined, strict: true }
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'jira.listTransitions', args, { timeoutMs: 30_000 })
    : window.api.jira.listTransitions(args)
}
