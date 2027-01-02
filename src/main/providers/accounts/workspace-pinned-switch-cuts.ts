import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from './automatic-switch-adapter'
import { workspaceRunsOwnAccount } from './workspace-account-pin'

const cutRunsOwnAccount = (provider: string, cut: AutomaticAccountSwitchCut): boolean =>
  workspaceRunsOwnAccount(provider, {
    worktreeId: cut.record?.location.workspaceId,
    wslDistro: cut.record?.location.wslDistro
  })

/** Which cuts run their workspace's own account: a pin set or cleared decides their switch anew. */
export const workspacePinsStamp = (
  provider: string,
  cuts: readonly AutomaticAccountSwitchCut[]
): string => `:pins:${cuts.map((cut) => (cutRunsOwnAccount(provider, cut) ? 1 : 0)).join('')}`

/**
 * A pinned workspace's chats stay on its account: switching the selection would not move them, so
 * they say why instead of quietly continuing on the account that ran out. The rest switch as usual.
 */
export async function switchAroundWorkspacePins<
  R extends {
    provider: 'claude' | 'codex'
    cuts: readonly AutomaticAccountSwitchCut[]
    isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
    sourceOnlyCuts?: readonly AutomaticAccountSwitchCut[]
  }
>(
  request: R,
  switchUnpinned: (request: R) => Promise<AutomaticAccountSwitchResult | undefined>
): Promise<AutomaticAccountSwitchResult | undefined> {
  const runsOwn = (cut: AutomaticAccountSwitchCut): boolean =>
    cutRunsOwnAccount(request.provider, cut)
  const pinned = request.cuts.filter(runsOwn)
  // A workspace pinned while the switch prepares supersedes it before it commits; pinned cuts
  // only record their source limit, so they keep the caller's currentness.
  const isCurrent = (cut: AutomaticAccountSwitchCut): boolean =>
    request.isCurrent(cut) && (pinned.includes(cut) || !runsOwn(cut))
  if (pinned.length === 0) {
    return switchUnpinned({ ...request, isCurrent })
  }
  const reasons = pinned.map((cut) => ({ cut, reason: 'workspace-pinned' as const }))
  const unpinned = request.cuts.filter((cut) => !pinned.includes(cut))
  const result = await switchUnpinned({
    ...request,
    cuts: unpinned,
    sourceOnlyCuts: pinned,
    isCurrent
  })
  if (!result) {
    return { reasons }
  }
  return 'reasons' in result
    ? { ...result, reasons: [...result.reasons, ...reasons] }
    : { ...result, skippedReasons: [...(result.skippedReasons ?? []), ...reasons] }
}
