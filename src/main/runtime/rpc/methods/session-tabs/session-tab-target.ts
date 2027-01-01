// The one owner/target resolution for session.tabs.* and markdown.* RPC methods.
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  callerTabPerson,
  isTeammateTabList,
  type TabListPerson,
  type TabPerson
} from '../../../../bots/team-share/teammate-rules'
import { tabListOfPty } from '../../../session-tabs/person/person-workspace-target'
import type { RpcContext } from '../../core'

export type SessionTabTarget = {
  /** Whose tab list this call reads and writes. */
  person: TabPerson
  /** The workspace selector for the target list (`id:person:...` for a teammate's own list). */
  selector: string
  /** True when targeting another person's list via `params.person`. */
  watched: boolean
  /** Paired device id for caller-local picks; omitted when acting on a watched list. */
  clientNavigationId?: string
  /** Reads the raw tab list frame (memoized once per request). */
  list: () => Promise<RuntimeMobileSessionTabsResult>
}

/**
 * Resolves the target tab list for a session-tab call.
 * - Without `params.person`: resolves the caller's own list; teammates cannot address raw `person:` keys.
 * - With `params.person`: resolves the named person's list. Teammates are refused on write methods
 *   unless `allowTeammateWatched` is explicitly set (watched close).
 */
export async function resolveSessionTabTarget(
  params: { worktree: string; person?: TabListPerson },
  context: Pick<RpcContext, 'runtime' | 'callerScope' | 'pairedDeviceId'>,
  options?: { allowTeammateWatched?: boolean }
): Promise<SessionTabTarget> {
  const { runtime, callerScope, pairedDeviceId } = context
  if (params.person) {
    if (callerScope?.kind === 'bot-share' && !options?.allowTeammateWatched) {
      throw Object.assign(new Error('forbidden'), { code: 'forbidden' })
    }
    const viewed = await runtime.parts.tabs.clientTabLists.readViewed(
      params.worktree,
      params.person,
      { includeAgentSenders: false }
    )
    const person: TabPerson = viewed.list === 'host' ? 'owner' : viewed.list
    const selector = isTeammateTabList(viewed.list)
      ? `id:${tabListOfPty({ worktreeId: viewed.frame.worktree, holder: viewed.list })}`
      : params.worktree
    return {
      person,
      selector,
      watched: true,
      list: async () => viewed.frame
    }
  }
  if (callerScope?.kind === 'bot-share') {
    const explicitId = runtime.parts.catalog.getExplicitSessionWorktreeIdSelector(params.worktree)
    if (explicitId && isPersonWorkspaceKey(explicitId)) {
      throw Object.assign(new Error('forbidden'), { code: 'forbidden' })
    }
  }
  let own: Promise<RuntimeMobileSessionTabsResult> | undefined
  const selector = await runtime.parts.tabs.callerTabLists.selectorOf(params.worktree, callerScope)
  return {
    person: callerTabPerson(callerScope),
    selector,
    watched: false,
    ...(pairedDeviceId ? { clientNavigationId: pairedDeviceId } : {}),
    list: () =>
      (own ??= runtime.parts.tabs.listMobileSessionTabs(params.worktree, pairedDeviceId, {
        includeAgentSenders: false
      }))
  }
}
