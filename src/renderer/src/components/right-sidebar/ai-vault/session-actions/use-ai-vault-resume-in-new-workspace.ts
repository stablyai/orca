import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useRepos } from '@/store/repos/use-repository-catalog'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  canResumeAiVaultSessionInNewWorkspace,
  resumeAiVaultSessionInNewWorkspace
} from './ai-vault-session-resume-in-new-workspace'

export type AiVaultResumeInNewWorkspaceActions = {
  canResume: (session: AiVaultSession, sourceWorkspaceId: string) => boolean
  resume: (session: AiVaultSession, sourceWorkspaceId: string) => void
}

export function useAiVaultResumeInNewWorkspace(): AiVaultResumeInNewWorkspaceActions {
  const repos = useRepos()
  const getKnownWorktreeById = useAppStore((state) => state.getKnownWorktreeById)
  return useMemo(
    () => ({
      canResume: (session, sourceWorkspaceId) =>
        canResumeAiVaultSessionInNewWorkspace(
          { repos, getKnownWorktreeById },
          session.agent,
          sourceWorkspaceId
        ),
      resume: (session, sourceWorkspaceId) => {
        void resumeAiVaultSessionInNewWorkspace(session, sourceWorkspaceId)
      }
    }),
    [repos, getKnownWorktreeById]
  )
}
