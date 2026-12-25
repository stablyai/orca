import { useCallback, useRef } from 'react'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import {
  notifyAiVaultSessionPreparationFailure,
  resolveAiVaultSessionLaunchTargetOrNotify
} from './ai-vault-session-launch-feedback'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultResumeStartup } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import type { AiVaultSessionResumeTargetState } from './ai-vault-session-resume'

export type AiVaultTerminalLaunchStartup = AiVaultResumeStartup &
  Pick<Parameters<typeof launchAiVaultSessionAndReveal>[0], 'aiVaultTitle'>

export function useAiVaultTerminalLaunch(
  activeWorktreeId: string | null,
  targetState: AiVaultSessionResumeTargetState,
  current?: () => boolean
) {
  const pendingResumes = useRef(new Set<string>())
  return useCallback(
    (
      session: AiVaultSession,
      targetWorktreeId: string | undefined,
      prepareStartup: (worktreeId: string) => Promise<AiVaultTerminalLaunchStartup>,
      describeFailure: (message: string) => string = (message) => message
    ): void => {
      if (current?.() === false) {
        return
      }
      const targetId = resolveAiVaultSessionLaunchTargetOrNotify({
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId,
        activeWorktreeId,
        targetWorktreeId,
        targetState
      })
      if (!targetId) {
        return
      }
      // Opening native chat in a new CLI forks a copy. Only resume requests share a launch.
      const pending = session.structuredSession ? null : pendingResumes.current
      const key = JSON.stringify([
        session.executionHostId,
        session.agent,
        session.id,
        targetId.worktreeId
      ])
      if (pending?.has(key)) {
        return
      }
      pending?.add(key)
      void prepareStartup(targetId.worktreeId)
        .then((startup) =>
          current?.() === false
            ? null
            : launchAiVaultSessionAndReveal(
                { agent: session.agent, worktreeId: targetId.worktreeId, ...startup },
                describeFailure,
                current
              )
        )
        .catch((error: unknown) => {
          if (current?.() !== false) {
            notifyAiVaultSessionPreparationFailure(error, session.agent, describeFailure)
          }
        })
        .finally(() => pending?.delete(key))
    },
    [activeWorktreeId, current, targetState]
  )
}
