// A shared agent's host that refuses this account's tab streams for now (or at all) is followed once it
// takes them: asked again on a timer meanwhile, it would only refuse for as long as the workspace is open.
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { sharedBotHostFor, subscribeSharedBotHosts } from './shared-bot-host-catalog'

function mayFollow(environmentId: string): boolean {
  const view = sharedBotHostFor({ kind: 'environment', environmentId })
  if (!view) {
    return true
  }
  if (view.ended || view.ownerLeaving) {
    return false
  }
  // An older host keeps teammates to chats. Updated, it is a new runtime, whose streams start anew.
  const status = lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(environmentId))
  return !status || status.capabilities?.includes(BOTS_SHARE_WORKSPACES_CAPABILITY) === true
}

/** Null when the host may be followed now. Otherwise `resume` runs once, when it may; the returned
 *  function cancels that. */
export function holdUntilSharedBotHostFollowable(
  environmentId: string,
  resume: () => void
): (() => void) | null {
  if (mayFollow(environmentId)) {
    return null
  }
  const stop = subscribeSharedBotHosts(() => {
    if (mayFollow(environmentId)) {
      stop()
      resume()
    }
  })
  return stop
}
