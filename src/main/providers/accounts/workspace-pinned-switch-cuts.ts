import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from './automatic-switch-adapter'
import { workspaceRunsOwnAccount } from './workspace-account-pin'

/**
 * A pinned workspace's chats stay on its account: switching the selection would not move them, so
 * they say why instead of quietly continuing on the account that ran out. The rest switch as usual.
 */
export async function switchAroundWorkspacePins<
  R extends { provider: 'claude' | 'codex'; cuts: readonly AutomaticAccountSwitchCut[] }
>(
  request: R,
  switchUnpinned: (request: R) => Promise<AutomaticAccountSwitchResult | undefined>
): Promise<AutomaticAccountSwitchResult | undefined> {
  const pinned = request.cuts.filter((cut) =>
    workspaceRunsOwnAccount(request.provider, {
      worktreeId: cut.record?.location.workspaceId,
      wslDistro: cut.record?.location.wslDistro
    })
  )
  if (pinned.length === 0) {
    return switchUnpinned(request)
  }
  const reasons = pinned.map((cut) => ({ cut, reason: 'workspace-pinned' as const }))
  const unpinned = request.cuts.filter((cut) => !pinned.includes(cut))
  const result = unpinned.length ? await switchUnpinned({ ...request, cuts: unpinned }) : undefined
  if (!result) {
    return { reasons }
  }
  return 'reasons' in result
    ? { reasons: [...result.reasons, ...reasons] }
    : { ...result, skippedReasons: [...(result.skippedReasons ?? []), ...reasons] }
}
