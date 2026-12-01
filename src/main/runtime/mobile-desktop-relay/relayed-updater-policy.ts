import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { failure, type RelayLink } from './mobile-desktop-relay-link'

export type RelayedUpdaterPolicyMethod = 'updater.check' | 'updater.install'

export function isRelayedUpdaterPolicyMethod(method: string): method is RelayedUpdaterPolicyMethod {
  return method === 'updater.check' || method === 'updater.install'
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function applyRelayedPhoneUpdaterPolicy(
  hosts: Pick<MobileDesktopRelayHosts, 'enforceUpdaterPolicy'>,
  host: Pick<MobileDesktopRelayHost, 'environmentId' | 'pairingRevision'>,
  link: {
    abortController?: { signal: AbortSignal }
    replies: { text: (frame: string) => string | null }
    phone: { reply: (frame: string) => void }
  },
  request: { id: string; method: RelayedUpdaterPolicyMethod },
  frame: string,
  isCurrent: () => boolean
): Promise<string | null> {
  const signal = link.abortController?.signal
  if (!isCurrent() || signal?.aborted) {
    return null
  }
  if (!hosts.enforceUpdaterPolicy) {
    return frame
  }
  const parsed: unknown = JSON.parse(frame)
  if (!isJsonRecord(parsed)) {
    return frame
  }
  const gate = await hosts.enforceUpdaterPolicy(host, request.method, parsed.params, {
    signal,
    isCurrent
  })
  if (!isCurrent() || signal?.aborted) {
    return null
  }
  if (gate.kind === 'respond') {
    const reply = link.replies.text(JSON.stringify({ ...gate.response, id: request.id }))
    if (reply) {
      link.phone.reply(reply)
    }
    return null
  }
  return JSON.stringify(gate.params === undefined ? parsed : { ...parsed, params: gate.params })
}

export function replyRelayedForwardFailure(
  link: RelayLink,
  request: { id: string; method: string },
  error: unknown,
  githubUnsupportedMessage: string
): void {
  const code =
    request.method === 'browser.tabCreate' ||
    request.method === 'status.get' ||
    isRelayedUpdaterPolicyMethod(request.method) ||
    (error instanceof Error && error.message === githubUnsupportedMessage)
      ? 'remote_runtime_unavailable'
      : 'runtime_source_mismatch'
  const message =
    error instanceof Error ? error.message : 'Unable to confirm the executing Orca server.'
  const reply = link.replies.text(failure(request.id, code, message))
  if (reply) {
    link.phone.reply(reply)
  }
}
