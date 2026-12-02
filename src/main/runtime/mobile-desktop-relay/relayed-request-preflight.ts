import { GITHUB_EXACT_OPERATION_UNSUPPORTED } from '../../../shared/github/work-items/work-item-target'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { failure, type RelayLink } from './mobile-desktop-relay-link'
import { verifyRelayedAntigravityGeneration } from './relay-antigravity-generation'
import type { PendingRelayedGeneration } from './relay-generation-cancellation'
import { verifyRelayedGitHubAuthority } from './relay-github-authority'
import { createRelayedBrowserTab } from './relayed-browser-tab-create'
import { relayedSourceControlGenerationOperation } from './relayed-phone-frames'

/** Run per-request relay preflight checks; returns true when the caller should forward `outgoing` to the host. */
export async function runRelayedRequestPreflight(args: {
  hosts: MobileDesktopRelayHosts
  prepareBrowserHost?: (host: MobileDesktopRelayHost) => Promise<string | null>
  link: RelayLink
  request: { id: string; method: string }
  outgoing: string
  socket: RemoteRuntimePassthroughSocket
  host: MobileDesktopRelayHost
  pendingGeneration: PendingRelayedGeneration | null
  isCurrent: () => boolean
  timeoutMs: number
}): Promise<boolean> {
  const { link, request, outgoing, socket, host, pendingGeneration, isCurrent, timeoutMs } = args
  try {
    if (request.method === 'status.get') {
      await args.prepareBrowserHost?.(host)
    }
    if (
      request.method === 'browser.tabCreate' &&
      (await createRelayedBrowserTab({
        hosts: args.hosts,
        prepareBrowserHost: args.prepareBrowserHost,
        link,
        frame: outgoing,
        socket,
        isCurrent,
        timeoutMs
      }))
    ) {
      return false
    }
    const verifyArgs = {
      method: request.method,
      frame: outgoing,
      socket,
      replies: link.replies,
      isCurrent,
      timeoutMs
    }
    const verification =
      verifyRelayedGitHubAuthority(verifyArgs) ??
      verifyRelayedAntigravityGeneration({
        ...verifyArgs,
        hosts: args.hosts,
        host,
        capabilityCache: link.antigravityCapabilities,
        signal: pendingGeneration?.abortController.signal,
        connectionSignal: link.abortController.signal
      })
    if (verification) {
      await verification
    }
    return isCurrent() && !pendingGeneration?.canceled
  } catch (error) {
    if (pendingGeneration?.canceled) {
      return false
    }
    if (isCurrent()) {
      const reply = link.replies.text(
        failure(
          request.id,
          request.method === 'browser.tabCreate' ||
            request.method === 'status.get' ||
            relayedSourceControlGenerationOperation(request.method) !== undefined ||
            (error instanceof Error && error.message === GITHUB_EXACT_OPERATION_UNSUPPORTED)
            ? 'remote_runtime_unavailable'
            : 'runtime_source_mismatch',
          error instanceof Error ? error.message : 'Unable to confirm the executing Orca server.'
        )
      )
      if (reply) {
        link.phone.reply(reply)
      }
    }
    return false
  }
}
