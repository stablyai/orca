import type { PreloadApi } from '../../../../../preload/api-types'
import {
  AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED,
  AI_VAULT_BOOKMARKS_UPDATE_REQUIRED,
  type AiVaultBookmarkMutation,
  type AiVaultBookmarkState
} from '../../../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import {
  AI_VAULT_BOOKMARK_NOTES_RUNTIME_CAPABILITY,
  AI_VAULT_BOOKMARKS_RUNTIME_CAPABILITY
} from '../../../../../shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import {
  assertActiveEnvironment,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'

type WebAiVaultBookmarksApi = Pick<
  NonNullable<Partial<PreloadApi>['ui']>,
  'getAiVaultBookmarks' | 'mutateAiVaultBookmarks'
>

const BOOKMARKS_TIMEOUT_MS = 15_000

/** An older host reports "update required" instead of failing on an unknown method or field. */
async function callBookmarksMethod(
  method: string,
  params?: AiVaultBookmarkMutation
): Promise<AiVaultBookmarkState> {
  const environmentId = requireActiveEnvironment().id
  const status = await getRemoteRuntimeStatus()
  // Why: the capability verdict belongs to the probed host; never send to a host switched in mid-probe.
  assertActiveEnvironment(environmentId)
  if (!status.capabilities?.includes(AI_VAULT_BOOKMARKS_RUNTIME_CAPABILITY)) {
    throw new Error(AI_VAULT_BOOKMARKS_UPDATE_REQUIRED)
  }
  const carriesNote =
    params?.kind === 'note' || (params?.kind === 'add' && params.bookmark.note !== undefined)
  if (carriesNote && !status.capabilities.includes(AI_VAULT_BOOKMARK_NOTES_RUNTIME_CAPABILITY)) {
    // Not "update required" for bookmarks as a whole: this host still keeps them.
    throw new Error(AI_VAULT_BOOKMARK_NOTES_UPDATE_REQUIRED)
  }
  return callRuntimeResult<AiVaultBookmarkState>(method, params, BOOKMARKS_TIMEOUT_MS)
}

/** Bookmarks live on the paired host, so this browser shares the desktop's list. */
export function createWebAiVaultBookmarksApi(): WebAiVaultBookmarksApi {
  return {
    getAiVaultBookmarks: () => callBookmarksMethod('ui.getAiVaultBookmarks'),
    mutateAiVaultBookmarks: (mutation) => callBookmarksMethod('ui.mutateAiVaultBookmarks', mutation)
  }
}
