import { useMemo } from 'react'
import { appStoreActions } from '@/store/actions'
import { useRepos } from '@/store/repos/use-repository-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  canResumeAiVaultSessionInNewWorkspace,
  resumeAiVaultSessionInNewWorkspace
} from './ai-vault-session-resume-in-new-workspace'

export type AiVaultResumeInNewWorkspaceActions = {
  canResume: (session: AiVaultSession, sourceWorkspaceId: string) => boolean
  resume: (session: AiVaultSession, sourceWorkspaceId: string, displayTitle?: string) => void
}

export function useAiVaultResumeInNewWorkspace(): AiVaultResumeInNewWorkspaceActions {
  const repos = useRepos()
  const getKnownWorktreeById = appStoreActions.getKnownWorktreeById
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  return useMemo(
    () => ({
      canResume: (session, sourceWorkspaceId) =>
        canResumeAiVaultSessionInNewWorkspace(
          { repos, getKnownWorktreeById, projects, projectHostSetups },
          session.agent,
          sourceWorkspaceId
        ),
      resume: (session, sourceWorkspaceId, displayTitle) => {
        void resumeAiVaultSessionInNewWorkspace(session, sourceWorkspaceId, displayTitle)
      }
    }),
    [repos, getKnownWorktreeById, projects, projectHostSetups]
  )
}
