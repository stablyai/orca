import { projectLiveChats } from '../workers/host-api/plugin-live-chats'
import type { RuntimeMobileSessionTabsResult } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobileSessionTabSubscription } from '../../runtime/construction/mobile-session-tab-subscription'

/** No paths or session identifiers are broadcast to frames; authorized workers read their selected workspace. */
export function bindPluginLiveChatEvents(
  runtime: {
    onMobileSessionTabsChanged: (
      listener: MobileSessionTabSubscription['listener'],
      navigation?: string,
      kind?: 'runtime',
      options?: Partial<MobileSessionTabSubscription>
    ) => () => void
  },
  events: {
    onChanged(listener: () => void): () => void
    options: { isPluginSystemEnabled(): boolean }
    panelBridge: { isDisposed: boolean; onInterestChanged(listener: () => void): () => void }
    wantsEvent(event: 'agent.liveChats.changed'): boolean
    emitEvent(event: 'agent.liveChats.changed', payload: object): void
  }
) {
  const signatures = new Map<string, string>()
  const interested = () =>
    !events.panelBridge.isDisposed &&
    events.options.isPluginSystemEnabled() &&
    events.wantsEvent('agent.liveChats.changed')
  const attach = () =>
    runtime.onMobileSessionTabsChanged(
      (frame: RuntimeMobileSessionTabsResult) => {
        if (!interested()) {
          return
        }
        const projected = projectLiveChats(frame)
        const signature = JSON.stringify(projected)
        if (signatures.get(frame.worktree) === signature) {
          return
        }
        signatures.delete(frame.worktree)
        signatures.set(frame.worktree, signature)
        if (signatures.size > 256) {
          const oldest = signatures.keys().next()
          if (!oldest.done) {
            signatures.delete(oldest.value)
          }
        }
        events.emitEvent('agent.liveChats.changed', {})
      },
      undefined,
      'runtime',
      {
        observation: 'caller',
        acceptsWorktree: interested,
        scope: 'agent-sessions',
        readsChatStatus: true
      }
    )
  let stop: (() => void) | undefined
  const update = () => {
    if (interested()) {
      stop ??= attach()
    } else if (stop) {
      const detach = stop
      stop = undefined
      detach()
      signatures.clear()
    }
  }
  const off = events.onChanged(update)
  const offPanel = events.panelBridge.onInterestChanged(update)
  update()
  return () => {
    off()
    offPanel()
    stop?.()
    signatures.clear()
  }
}
