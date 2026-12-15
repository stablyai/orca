import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  AUTOMATION_QUEUE_RUNTIME_CAPABILITY,
  AUTOMATION_QUEUE_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/automations/automation-runtime-capabilities'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type {
  AutomationQueueItem,
  AutomationQueueItemInput,
  AutomationQueueStatus
} from '../../../../../shared/automations/queue/automation-queue-types'
import { assertAuthorityCapability, REQUEST_TIMEOUT_MS } from '../hosts/automation-capability-probe'
import type { AutomationHostTarget } from '../hosts/automation-host-client'

/** The host that owns one automation, as the queue calls address it. */
export type AutomationQueueHost = {
  target: AutomationHostTarget
  authority: AutomationAuthorityRef
}

const options = { timeoutMs: REQUEST_TIMEOUT_MS }

export async function readAutomationQueueStatus(
  host: AutomationQueueHost,
  automationId: string
): Promise<AutomationQueueStatus> {
  // An older host has no queue methods; say so instead of a raw method-not-found error.
  await assertAuthorityCapability(
    host.authority,
    AUTOMATION_QUEUE_RUNTIME_CAPABILITY,
    AUTOMATION_QUEUE_UPDATE_REQUIRED_MESSAGE
  )
  const result = await callRuntimeRpc<{ status: AutomationQueueStatus }>(
    host.target,
    'automation.queue.status',
    { id: automationId },
    options
  )
  return result.status
}

export async function addAutomationQueueItem(
  host: AutomationQueueHost,
  automationId: string,
  item: AutomationQueueItemInput
): Promise<AutomationQueueItem> {
  const result = await callRuntimeRpc<{ item: AutomationQueueItem }>(
    host.target,
    'automation.queue.add',
    { id: automationId, ...item },
    options
  )
  return result.item
}

export async function removeAutomationQueueItem(
  host: AutomationQueueHost,
  automationId: string,
  itemId: string
): Promise<void> {
  await callRuntimeRpc(
    host.target,
    'automation.queue.remove',
    { id: automationId, itemId },
    options
  )
}

export async function moveAutomationQueueItem(
  host: AutomationQueueHost,
  automationId: string,
  itemId: string,
  index: number
): Promise<void> {
  await callRuntimeRpc(
    host.target,
    'automation.queue.move',
    { id: automationId, itemId, index },
    options
  )
}

export async function stopAutomationQueueFlow(
  host: AutomationQueueHost,
  automationId: string,
  flowId: string
): Promise<void> {
  await callRuntimeRpc(
    host.target,
    'automation.queue.stopFlow',
    { id: automationId, flowId },
    options
  )
}
