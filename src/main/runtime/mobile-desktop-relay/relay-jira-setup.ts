import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  JIRA_CONNECT,
  JIRA_MOBILE_DESTINATION_CAPABILITY,
  JIRA_RELAY_REQUEST_PREFIX
} from '../../../shared/work-items/jira-mobile-setup'
import { JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY } from '../../../shared/work-items/task-source-runtime-capabilities'
import { RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/host-runtime-capabilities'
import type { ExpectedRuntimeSource } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES,
  serializeRemoteRuntimePayload
} from '../../../shared/remote-runtime/remote-runtime-memory-limits'
import { Connect } from '../../../shared/rpc-contract/jira/jira-params'
import type { RpcRequest } from '../rpc/core'
import {
  type JiraSetupOwner,
  JiraSetupRefusal,
  jiraDestinationChanged
} from '../rpc/server/jira-setup-owner'
import { describeRelayHost } from './mobile-relay-host-descriptions'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RelayLink } from './mobile-desktop-relay-link'

export type JiraRelayTarget = {
  link: RelayLink
  pairingRevision: number
  source: ExpectedRuntimeSource
  label: string
}
export type JiraRelayCommitResult = 'connected' | 'refused' | 'unknown'

const statusReply = lazyZodSchema(() =>
  z.object({
    ok: z.literal(true),
    result: z.object({
      runtimeId: z.string(),
      hostDescriptor: z.object({ installationId: z.string() }),
      capabilities: z.array(z.string())
    })
  })
)

const connectReply = lazyZodSchema(() =>
  z.object({
    ok: z.literal(true),
    result: z.object({ ok: z.literal(true) })
  })
)

export async function confirmJiraRelayTarget(
  hosts: Pick<MobileDesktopRelayHosts, 'list' | 'requireJiraAvailability'>,
  environmentId: string,
  owner: JiraSetupOwner,
  getLink: (pairingRevision: number) => Promise<RelayLink>,
  isCurrent: (link: RelayLink) => boolean,
  expected?: JiraRelayTarget
): Promise<JiraRelayTarget> {
  const listing = await owner.wait(() => hosts.list())
  const row = describeRelayHost(listing, environmentId)
  const requireAvailability = hosts.requireJiraAvailability
  if (!row || !requireAvailability) {
    throw new JiraSetupRefusal('jira_setup_unavailable', 'Could not verify the selected server.')
  }
  const { pairingRevision } = row.identity
  const runtimeId = listing.statusByEnvironmentId.get(environmentId)?.status?.runtimeId
  await owner.wait(() => requireAvailability(environmentId, pairingRevision))
  if (row.relay === 'update-needed') {
    throw new JiraSetupRefusal('jira_setup_update_needed', 'Update Orca on the selected server.')
  }
  if (row.relay !== 'ready' || !row.installationId || !runtimeId) {
    throw new JiraSetupRefusal('jira_setup_unavailable', 'Could not verify the selected server.')
  }
  const source = { runtimeId, sourceId: row.installationId }
  const link = expected?.link ?? (await owner.wait(() => getLink(pairingRevision)))
  if (
    !isCurrent(link) ||
    (expected &&
      (expected.pairingRevision !== pairingRevision ||
        expected.source.runtimeId !== runtimeId ||
        expected.source.sourceId !== source.sourceId))
  ) {
    throw jiraDestinationChanged()
  }
  const { host, socket } = await owner.wait(() => link.opened)
  if (!isCurrent(link) || host.pairingRevision !== pairingRevision || !socket.sendImmediate) {
    throw jiraDestinationChanged()
  }
  const id = JIRA_RELAY_REQUEST_PREFIX + randomUUID()
  let probeSent = false
  const reply = await owner.wait(() =>
    link.replies.request(
      id,
      () =>
        (probeSent = isCurrent(link) && socket.send(JSON.stringify({ id, method: 'status.get' }))),
      owner.remaining(),
      owner.signal,
      () => probeSent
    )
  )
  const parsed = statusReply.safeParse(reply)
  if (
    !isCurrent(link) ||
    !parsed.success ||
    parsed.data.result.runtimeId !== runtimeId ||
    parsed.data.result.hostDescriptor.installationId !== source.sourceId
  ) {
    throw jiraDestinationChanged()
  }
  const caps = parsed.data.result.capabilities
  if (
    ![
      JIRA_MOBILE_DESTINATION_CAPABILITY,
      JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY,
      RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY
    ].every((cap) => caps.includes(cap))
  ) {
    throw new JiraSetupRefusal('jira_setup_update_needed', 'Update Orca on the selected server.')
  }
  await owner.wait(() => requireAvailability(environmentId, pairingRevision))
  if (!isCurrent(link) || socket !== link.socket) {
    throw jiraDestinationChanged()
  }
  return { link, source, pairingRevision, label: row.label }
}

export async function commitJiraRelayTarget(
  target: JiraRelayTarget,
  request: RpcRequest,
  admit: () => boolean,
  retireLink: () => void
): Promise<JiraRelayCommitResult> {
  const { link, source } = target
  const socket = link.socket
  const parsed = Connect.safeParse(request.params)
  if (!socket?.sendImmediate || !parsed.success) {
    return 'refused'
  }
  const id = JIRA_RELAY_REQUEST_PREFIX + randomUUID()
  let frame: string
  try {
    frame = serializeRemoteRuntimePayload(
      { id, method: JIRA_CONNECT, params: parsed.data, expectedRuntimeSource: source },
      REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES
    )
  } catch {
    return 'refused'
  }
  const send = socket.sendImmediate
  const attempt: { stage: 'registered' | 'refused' | 'sent' | 'unknown' } = { stage: 'registered' }
  try {
    const reply = await link.replies.request(
      id,
      () => {
        try {
          attempt.stage = send(frame, admit)
          return attempt.stage === 'sent'
        } catch {
          attempt.stage = 'unknown'
          return false
        } finally {
          frame = ''
        }
      },
      27_000,
      link.abortController.signal,
      () => attempt.stage === 'sent'
    )
    return connectReply.safeParse(reply).success ? 'connected' : 'unknown'
  } catch {
    // A synchronous close may settle the reply waiter before send returns. Attribute it afterwards.
    if (attempt.stage === 'unknown') {
      retireLink()
    }
    return attempt.stage === 'registered' || attempt.stage === 'refused' ? 'refused' : 'unknown'
  }
}
