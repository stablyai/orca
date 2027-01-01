import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import { useTranslate } from '@/i18n/use-translate'
import { worktreeCopyOwnerKey } from '@/store/slices/worktrees/metadata/worktree-copy-review-clear'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getRuntimePathBasename,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import type { ProgramStatusPresentation } from '#shared/program-status/presentation'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { sidebarWorkspaceName } from './workspace-card/identity/worktree-card-title-display'
import { findAgentLiveWorktree } from './worktree-agent-live-worktree-mismatch'

/** A row that is stopping or needs the user keeps its line for that. */
export function rowHasRoomForElsewhere(
  dotState: AgentDotState,
  stoppingLabel: string | null,
  { attention }: ProgramStatusPresentation
): boolean {
  return (
    stoppingLabel === null &&
    !attention &&
    dotState !== 'blocked' &&
    dotState !== 'waiting' &&
    dotState !== 'permission'
  )
}

/** "in login-page" for an agent that started in another worktree than the one its row is listed under. */
export function useAgentElsewhereLabel(
  entry: Pick<AgentStatusEntry, 'providerSession'> | null | undefined,
  worktreeId: string,
  hostId: ExecutionHostId | undefined
): string | null {
  const t = useTranslate()
  const cwd = entry?.providerSession?.cwd
  const listed = cwd ? splitWorktreeIdForFilesystem(worktreeId) : null
  const elsewhere =
    !!cwd &&
    !!listed &&
    normalizeRuntimePathForComparison(cwd) !==
      normalizeRuntimePathForComparison(listed.worktreePath)
  // A name, not a row: the card stays still when its repo's worktrees change in other ways.
  const name = useAppStoreFieldsWhen(
    elsewhere,
    ['worktreesByRepo', 'detectedWorktreesByRepo'],
    (state) => {
      if (!cwd || !listed) {
        return null
      }
      const visible = selectWorktreesByRepo(state)[listed.repoId] ?? []
      const detected = selectDetectedWorktreesByRepo(state)[listed.repoId]?.worktrees ?? []
      const known = [...visible, ...detected]
      const copies = known.filter((worktree) => worktree.id === worktreeId)
      // Two hosts can list the same id; then only the row's own host counts.
      const own = copies.every(
        (copy) => worktreeCopyOwnerKey(copy) === worktreeCopyOwnerKey(copies[0])
      )
        ? copies[0]
        : copies.find((copy) => (copy.hostId ?? 'local') === (hostId ?? 'local'))
      const live = own && findAgentLiveWorktree(cwd, own, known)
      if (!live) {
        return null
      }
      const shown = sidebarWorkspaceName(live, t).trim() || live.branch?.trim() || null
      // Claude names the branch `worktree-<folder>`; the folder alone fits the row.
      const folder = getRuntimePathBasename(live.path)
      return shown === `worktree-${folder}` ? folder : shown
    },
    null
  )
  return name
    ? t('sidebar.agentElsewhere', 'in {{workspace}}', {
        workspace: name,
        interpolation: { escapeValue: false }
      })
    : null
}
