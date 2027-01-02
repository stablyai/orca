import { i18n, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getTranslationResourceVersion } from '@/i18n/translation-resource-version'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { getRepoIdFromWorktreeId, getWorktreePathBasenameFromId } from '#shared/worktree/id'
import type { Worktree } from '#shared/worktree/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const STANDALONE_ACTIVITY_WORKTREE_REPO_ID = '__activity_standalone__'
const STANDALONE_ACTIVITY_WORKTREES_CAP = 200
const standaloneActivityWorktrees = new Map<string, Worktree>()
// Stand-ins keep the deleted checkout's repo id and name, so only identity tells them apart.
const standInWorktrees = new WeakSet<Worktree>()
// The cached rows carry a localized displayName, so they cannot outlive a language switch.
let cachedDisplayNameScope: string | undefined

function buildStandaloneActivityWorktree(
  worktreeId: string,
  executionHostId?: ExecutionHostId,
  t: Translate = translate
): Worktree {
  // A deleted or not yet listed checkout is still named by its id.
  const checkoutName = getWorktreePathBasenameFromId(worktreeId)
  const displayName =
    checkoutName ||
    (worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      ? t('auto.components.activity.standaloneWorktree.floatingTerminal', 'Floating terminal')
      : t('auto.components.activity.standaloneWorktree.standaloneTerminal', 'Standalone terminal'))
  return {
    id: worktreeId,
    ...(executionHostId ? { hostId: executionHostId } : {}),
    repoId: checkoutName
      ? getRepoIdFromWorktreeId(worktreeId)
      : STANDALONE_ACTIVITY_WORKTREE_REPO_ID,
    path: '',
    head: '',
    // A folder name is not a branch; as one it could match an unrelated pull request.
    branch: checkoutName ? '' : displayName,
    isBare: false,
    isMainWorktree: false,
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

/** True for the stand-in owner of a pane whose workspace is gone; the floating terminal is a real surface. */
export function isOrphanedActivityWorktree(worktree: Worktree): boolean {
  return standInWorktrees.has(worktree) && worktree.id !== FLOATING_TERMINAL_WORKTREE_ID
}

/** Synthetic rows change with this scope, so cached Activity owners must too. */
export function standaloneActivityWorktreeScope(): string {
  return `${i18n.language}\0${getTranslationResourceVersion()}`
}

/** Return a stable synthetic worktree for activity whose workspace is not in the catalog. */
export function standaloneActivityWorktree(
  worktreeId: string,
  executionHostId?: ExecutionHostId,
  t?: Translate
): Worktree {
  const displayNameScope = standaloneActivityWorktreeScope()
  if (cachedDisplayNameScope !== displayNameScope) {
    cachedDisplayNameScope = displayNameScope
    standaloneActivityWorktrees.clear()
  }
  const cacheKey = `${worktreeId}\0${executionHostId ?? ''}`
  let worktree = standaloneActivityWorktrees.get(cacheKey)
  if (!worktree) {
    if (standaloneActivityWorktrees.size >= STANDALONE_ACTIVITY_WORKTREES_CAP) {
      standaloneActivityWorktrees.clear()
    }
    worktree = buildStandaloneActivityWorktree(worktreeId, executionHostId, t)
    standaloneActivityWorktrees.set(cacheKey, worktree)
    standInWorktrees.add(worktree)
  }
  return worktree
}
