import type { IDisposable } from '@xterm/xterm'
import { registerHibernatedAgentWakeOwner } from '@/lib/agent-session/resume/hibernated-agent-wake-owners'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'

type WakeablePaneBinding = IDisposable & {
  wakeHibernatedAgentIfArmed?: (
    claimedProviderSessions?: Set<string>,
    paneKey?: string,
    skipDeferredRetry?: boolean
  ) => string | null
}

/** Wakes this tab's armed hibernated agents when a wake targets its workspace, or the one pane a
 *  wake names, found by its leaf rather than by visiting the tab's other panes. */
export function listenForHibernatedAgentWake(
  worktreeId: string,
  tabId: string,
  getBindings: () => Iterable<WakeablePaneBinding>,
  getBindingForLeaf: (leafId: string) => WakeablePaneBinding | undefined,
  getBindingForPaneId?: (paneId: number) => WakeablePaneBinding | undefined
): () => void {
  return registerHibernatedAgentWakeOwner({
    worktreeId,
    tabId,
    wake: (detail) => {
      let bindings: Iterable<WakeablePaneBinding>
      if (!detail.paneKey) {
        bindings = getBindings()
      } else {
        const leafId = parsePaneKey(detail.paneKey)?.leafId
        if (leafId) {
          const target = getBindingForLeaf(leafId)
          bindings = target ? [target] : []
        } else {
          const legacy = parseLegacyNumericPaneKey(detail.paneKey)
          if (legacy?.tabId !== tabId) {
            bindings = []
          } else {
            const target = getBindingForPaneId?.(Number(legacy.numericPaneId))
            if (target) {
              bindings = [target]
            } else if (getBindingForPaneId) {
              // Sparse legacy keys (e.g. tab:5 on a single-pane tab) only fall back when unambiguous; stop after 2 elements.
              const iter = getBindings()[Symbol.iterator]()
              const first = iter.next()
              bindings = !first.done && iter.next().done ? [first.value] : []
            } else {
              bindings = getBindings()
            }
          }
        }
      }
      for (const binding of bindings) {
        const claimKey = binding.wakeHibernatedAgentIfArmed?.(
          detail.wokenClaimKeys,
          detail.paneKey,
          detail.skipDeferredRetry
        )
        if (claimKey) {
          detail.wokenClaimKeys?.add(claimKey)
        }
      }
    }
  })
}
