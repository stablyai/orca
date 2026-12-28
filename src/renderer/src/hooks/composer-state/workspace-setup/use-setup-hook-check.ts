import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { HookCheckResult } from '#shared/rpc-contract/repo-rpc-results'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import {
  getComposerSetupInspectionCommit,
  readWorkspaceSetupInspection
} from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'

type HookAnswer = {
  contextKey: string
  hooks: OrcaHooks | null
  failed: boolean
  askedAt: number
  /** A Create of this project stopped because setup needs a Run/Skip choice. */
  choiceRequested: boolean
}

/** Reads a repo's orca.yaml hooks, and keeps each answer with the host and repo it belongs to. */
export function useSetupHookCheck({
  selectedRepoExecutionHostId,
  selectedRepoHookContextKey,
  revealSetupChoice
}: {
  selectedRepoExecutionHostId: ExecutionHostId | null
  selectedRepoHookContextKey: string | null
  revealSetupChoice: () => void
}) {
  const [answers, setAnswers] = useState<readonly HookAnswer[]>([]) // newest first
  const [answersShownFor, setAnswersShownFor] = useState(selectedRepoHookContextKey)
  if (answersShownFor !== selectedRepoHookContextKey) {
    setAnswersShownFor(selectedRepoHookContextKey)
    // Create must ask again about a project left earlier: its script may have changed.
    setAnswers(answers.slice(0, 1))
  }
  const selectedAnswer = answers.find((answer) => answer.contextKey === selectedRepoHookContextKey)

  const hookCheckRef = useRef<{
    key: string
    promise: Promise<HookCheckResult>
  } | null>(null)

  const loadHookCheckForRepo = useCallback(
    (targetRepoId: string, options?: { background?: boolean }): Promise<HookCheckResult> => {
      const background = options?.background === true
      // A submit must not reuse the open-time check's stopped-distro refusal.
      const key = JSON.stringify([
        selectedRepoExecutionHostId ?? 'local',
        targetRepoId,
        ...(background ? ['background'] : [])
      ])
      const existing = hookCheckRef.current
      if (existing?.key === key) {
        return existing.promise
      }
      // Evict rejected checks so transient errors can retry; inspect only the repo’s known host.
      const promise: Promise<HookCheckResult> = (
        selectedRepoExecutionHostId
          ? checkRuntimeHooks(selectedRepoExecutionHostId, targetRepoId, { background })
          : Promise.reject(new Error('The project host is unknown.'))
      ).catch((error: unknown) => {
        if (hookCheckRef.current?.promise === promise) {
          hookCheckRef.current = null
        }
        throw error
      })
      hookCheckRef.current = { key, promise }
      return promise
    },
    [selectedRepoExecutionHostId]
  )

  const checkSelectedRepoHooks = useCallback(
    async (repoId: string, phase: 'background' | 'submit', isCancelled: () => boolean) => {
      const contextKey = selectedRepoHookContextKey
      const askedAt = performance.now()
      const outcome = await readWorkspaceSetupInspection(
        () => loadHookCheckForRepo(repoId, { background: phase === 'background' }),
        isCancelled
      )
      const commit = getComposerSetupInspectionCommit(outcome, phase)
      if (!commit || !contextKey || isCancelled()) {
        return commit
      }
      const failed = outcome.status === 'failed'
      setAnswers((current) => {
        const previous = current.find((answer) => answer.contextKey === contextKey)
        const keepNewer = failed && previous && !previous.failed && previous.askedAt > askedAt
        return [
          keepNewer
            ? previous
            : { contextKey, hooks: commit.hooks, failed, askedAt, choiceRequested: false },
          ...current.filter((answer) => answer !== previous)
        ]
      })
      return commit
    },
    [loadHookCheckForRepo, selectedRepoHookContextKey]
  )

  const setChoiceRequested = useCallback(
    (choiceRequested: boolean): void =>
      setAnswers((current) =>
        current.map((answer) =>
          answer.contextKey === selectedRepoHookContextKey ? { ...answer, choiceRequested } : answer
        )
      ),
    [selectedRepoHookContextKey]
  )
  const requestSetupChoice = useCallback(() => setChoiceRequested(true), [setChoiceRequested])

  // The user may have left the project whose Create asks; reveal the choice only where it belongs.
  const choiceRequested = selectedAnswer?.choiceRequested === true
  useEffect(() => {
    if (choiceRequested) {
      setChoiceRequested(false)
      revealSetupChoice()
    }
  }, [choiceRequested, revealSetupChoice, setChoiceRequested])

  return {
    yamlHooks: selectedAnswer?.hooks ?? null,
    hooksChecked: selectedAnswer !== undefined,
    checkSelectedRepoHooks,
    requestSetupChoice
  }
}
