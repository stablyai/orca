import type {
  JiraConnectionStatus,
  JiraProject,
  JiraSiteSelection
} from '../../../../shared/jira/jira-types'
import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import {
  captureRuntimeEnvironmentRequestRevision,
  getRuntimeEnvironmentRevision,
  type IntegrationHostWritePin
} from '../rpc/environment-revisions/runtime-environment-revision'
import { parseJiraConnectionStatus } from './runtime-jira-connection-status'

type SharedJiraStatusRead = {
  result: Promise<JiraConnectionStatus>
  admission: AbortController
  readers: number
  sent: boolean
}

const inFlightJiraStatus = new Map<string, SharedJiraStatusRead>()

function jiraStatusKey(target: RuntimeClientTarget): string {
  return target.kind === 'environment'
    ? `${target.environmentId}@${getRuntimeEnvironmentRevision(target.environmentId) ?? ''}`
    : 'local'
}

/** Drops any pre-mutation in-flight status read so post-write refreshes read fresh host state. */
export function invalidateInFlightJiraStatus(target: RuntimeClientTarget): void {
  inFlightJiraStatus.delete(jiraStatusKey(target))
}

export function captureJiraTargetRevision(
  target: RuntimeClientTarget,
  pin?: IntegrationHostWritePin
): number | undefined {
  return target.kind === 'environment'
    ? captureRuntimeEnvironmentRequestRevision(
        target.environmentId,
        pin?.expectedEnvironmentPairingRevision
      )
    : undefined
}

export function isSameJiraTargetRevision(
  target: RuntimeClientTarget,
  revision: number | undefined
): boolean {
  return (
    target.kind !== 'environment' ||
    getRuntimeEnvironmentRevision(target.environmentId) === revision
  )
}

export async function jiraStatusForTarget(
  target: RuntimeClientTarget,
  leaving?: AbortSignal,
  fresh = false
): Promise<JiraConnectionStatus> {
  if (leaving?.aborted) {
    throw abortSignalReason(leaving)
  }
  const pairingRevision =
    target.kind === 'environment' ? getRuntimeEnvironmentRevision(target.environmentId) : undefined
  if (fresh) {
    return parseJiraConnectionStatus(
      target.kind === 'environment'
        ? await callRuntimeRpc<unknown>(target, 'jira.status', undefined, {
            timeoutMs: 15_000,
            expectedEnvironmentPairingRevision: pairingRevision,
            ...(leaving ? { admissionSignal: leaving } : {})
          })
        : await window.api.jira.status()
    )
  }
  const key = jiraStatusKey(target)
  let shared = inFlightJiraStatus.get(key)
  if (!shared) {
    const started: SharedJiraStatusRead = {
      result: Promise.resolve({ connected: false, viewer: null }),
      admission: new AbortController(),
      readers: 0,
      sent: target.kind === 'local'
    }
    started.result = (
      target.kind === 'environment'
        ? callRuntimeRpc<unknown>(target, 'jira.status', undefined, {
            timeoutMs: 15_000,
            expectedEnvironmentPairingRevision: pairingRevision,
            admissionSignal: started.admission.signal,
            beforeSend: () => {
              started.sent = true
            }
          })
        : window.api.jira.status()
    )
      .then(parseJiraConnectionStatus)
      .finally(() => {
        if (inFlightJiraStatus.get(key) === started) {
          inFlightJiraStatus.delete(key)
        }
      })
    inFlightJiraStatus.set(key, started)
    shared = started
  }
  const joined = shared
  joined.readers += 1
  const release = (): void => {
    joined.readers -= 1
    if (joined.readers > 0 || joined.sent) {
      return
    }
    joined.admission.abort()
    if (inFlightJiraStatus.get(key) === joined) {
      inFlightJiraStatus.delete(key)
    }
  }
  try {
    return await (leaving ? waitForPromiseWithSignal(joined.result, leaving) : joined.result)
  } finally {
    release()
  }
}

export async function jiraListProjectsForTarget(
  target: RuntimeClientTarget,
  siteId?: JiraSiteSelection | null
): Promise<JiraProject[]> {
  return target.kind === 'environment'
    ? callRuntimeRpc<JiraProject[]>(target, 'jira.listProjects', siteId ? { siteId } : undefined, {
        timeoutMs: 30_000
      })
    : window.api.jira.listProjects(siteId ? { siteId } : undefined)
}
