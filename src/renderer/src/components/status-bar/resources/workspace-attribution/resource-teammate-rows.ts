import type { TeammateMemory } from '../../../../../../shared/diagnostics/process-stats-types'
import type { Translate } from '@/i18n/use-translate'
import type { UnifiedWorktreeRow } from './resource-usage-merge-types'

/** Each teammate's sample as a workspace-shaped row, so the panel draws it with the owner's own rows.
 *  Its terminals end by the opaque id main gave them and always ask first; its chats can't be opened
 *  from here. */
export function teammateResourceRows(
  teammates: readonly TeammateMemory[],
  t: Translate
): UnifiedWorktreeRow[] {
  return teammates.map((teammate) => ({
    worktreeId: `teammate:${teammate.teammateId}`,
    worktreeName: teammate.name,
    repoId: '',
    repoName: '',
    cpu: teammate.cpu,
    memory: teammate.memory,
    history: teammate.history,
    hasLocalSamples: true,
    isRemote: false,
    unplaced: true,
    browsers: [],
    teammate: { name: teammate.name },
    ...(teammate.chats?.length ? { chats: teammate.chats } : {}),
    sessions: teammate.sessions.map((session) => ({
      sessionId: session.sessionId,
      paneKey: null,
      pid: session.pid,
      label: session.label ?? t('resourceManager.teammateTerminal', 'Terminal'),
      bound: true,
      agentOwnership: 'unknown',
      tabId: null,
      cpu: session.cpu,
      memory: session.memory,
      hasLocalSamples: true,
      teammateName: teammate.name
    }))
  }))
}
