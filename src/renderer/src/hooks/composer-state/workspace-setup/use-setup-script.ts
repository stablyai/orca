import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getRepoSshConnectionId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { HookCheckResult } from '#shared/rpc-contract/repo-rpc-results'
import {
  getDefaultSetupDecision,
  getSetupConfig
} from '#shared/workspace-setup/hooks/orca-hook-setup-config'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { FolderSetupSupport } from '@/lib/workspace/creation/setup/folder-setup-support'
import {
  deriveWorkspaceSetupState,
  getComposerSetupInspectionCommit,
  readWorkspaceSetupInspection
} from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'

type CheckPhase = 'background' | 'submit'
type KeptChoice = { repoId: string; decision: 'run' | 'skip' }
type PendingCheck = { key: string; askedAt: number; promise: Promise<HookCheckResult> }
type SetupAnswer = {
  repoKey: string
  hooks: OrcaHooks | null
  askedAt: number
  /** The stay on the repo that asked. */
  visit: object
}

/** Newest first. Of one repo the answer asked for last is kept, unless it found no hooks. */
function addSetupAnswer(
  answers: readonly SetupAnswer[],
  next: SetupAnswer
): readonly SetupAnswer[] {
  const known = answers.find((answer) => answer.repoKey === next.repoKey)
  const kept = known?.hooks && known.askedAt > next.askedAt ? known : next
  return [kept, ...answers.filter((answer) => answer !== known)]
}

/** The selected repo's setup script: what its host answered, and whether this workspace runs it. */
export function useSetupScript({
  repoId,
  selectedRepo,
  executionHostId,
  runtimeEnvironmentId,
  support,
  enabled,
  initialChoice,
  keepsChoice
}: {
  repoId: string
  selectedRepo: Repo | undefined
  executionHostId: ExecutionHostId | null
  runtimeEnvironmentId: string | null
  support: FolderSetupSupport
  /** False while the start page would open a chat instead: then nothing asks the host. */
  enabled: boolean
  /** What a saved draft had chosen, for its own repo. */
  initialChoice: KeptChoice | null
  /** The start page's Run/Skip stands until its user changes it, also after a new answer. */
  keepsChoice: boolean
}) {
  const [answers, setAnswers] = useState<readonly SetupAnswer[]>([])
  const [decision, setDecision] = useState<'run' | 'skip' | null>(null)
  const [keptChoice, setKeptChoice] = useState(initialChoice)
  const keptDecision = keptChoice?.repoId === repoId ? keptChoice.decision : null
  const pendingCheckRef = useRef<PendingCheck | null>(null)
  const askCountRef = useRef(0)

  // From the repo itself: the SSH status arrives later and must not make it another project.
  const connectionId = selectedRepo ? getRepoSshConnectionId(selectedRepo) : null
  const repoKey =
    enabled && executionHostId ? JSON.stringify([executionHostId, connectionId, repoId]) : null
  const [visit, setVisit] = useState({ repoKey })
  if (visit.repoKey !== repoKey) {
    setVisit({ repoKey })
  }
  // An answer from an earlier visit no longer counts once another repo's answer followed it.
  const answer = answers.find(
    (candidate, index) =>
      candidate.repoKey === repoKey && (index === 0 || candidate.visit === visit)
  )
  const isChecked = answer !== undefined
  const hooks = answer?.hooks ?? null
  // "No hooks" can also be a failed read, so behind another repo's answer Create asks again.
  const isSettled = isChecked && (hooks !== null || answer === answers[0])
  const isCheckPending = repoKey !== null && !isChecked

  const setupConfig = useMemo(
    () => (selectedRepo && support === 'supported' ? getSetupConfig(selectedRepo, hooks) : null),
    [hooks, selectedRepo, support]
  )
  const {
    setupPolicy,
    requiresExplicitSetupChoice,
    resolvedSetupDecision,
    shouldWaitForSetupCheck
  } = deriveWorkspaceSetupState(
    selectedRepo,
    setupConfig,
    decision,
    support !== 'unsupported',
    support === 'pending' || isCheckPending
  )
  const defaultDecision = shouldWaitForSetupCheck
    ? null
    : getDefaultSetupDecision(Boolean(setupConfig), setupPolicy)

  const loadHooks = useCallback(
    (hostId: ExecutionHostId, phase: CheckPhase): PendingCheck => {
      // A submit must not reuse the open-time check's stopped-distro refusal.
      const key = JSON.stringify([hostId, connectionId, repoId, phase])
      const pending = pendingCheckRef.current
      if (pending?.key === key) {
        return pending
      }
      const promise = checkRuntimeHooks(hostId, repoId, {
        background: phase === 'background'
      }).catch((error: unknown) => {
        // Evict rejected checks so transient errors can retry.
        if (pendingCheckRef.current?.promise === promise) {
          pendingCheckRef.current = null
        }
        throw error
      })
      askCountRef.current += 1
      const check = { key, askedAt: askCountRef.current, promise }
      pendingCheckRef.current = check
      return check
    },
    [connectionId, repoId]
  )

  /** Asks the host and keeps the answer for its repo, also when another one is selected by then. */
  const ask = useCallback(
    async (phase: CheckPhase, isCancelled: () => boolean) => {
      if (!repoKey || !executionHostId) {
        return null
      }
      const { askedAt, promise } = loadHooks(executionHostId, phase)
      const outcome = await readWorkspaceSetupInspection(() => promise, isCancelled)
      const commit = getComposerSetupInspectionCommit(outcome, phase)
      if (commit) {
        const next = { repoKey, hooks: commit.hooks, askedAt, visit }
        setAnswers((current) => addSetupAnswer(current, next))
      }
      return commit
    },
    [executionHostId, loadHooks, repoKey, visit]
  )

  useEffect(() => {
    let cancelled = false
    // Folder projects have setup scripts too; hosts without folder setup report none for them.
    // Opening the composer is not a user act on the repo's WSL distro; Create checks again.
    void ask('background', () => cancelled)
    return () => {
      cancelled = true
    }
  }, [
    ask,
    runtimeEnvironmentId // null until settings arrive
  ])

  // A new script or policy drops a choice that is not kept, also when the default stays the same.
  useEffect(() => {
    setDecision(keptDecision ?? defaultDecision)
  }, [keptDecision, defaultDecision, setupConfig, setupPolicy, shouldWaitForSetupCheck])

  const chooseDecision = useCallback(
    (choice: 'run' | 'skip'): void => {
      setDecision(choice)
      if (keepsChoice) {
        setKeptChoice({ repoId, decision: choice })
      }
    },
    [keepsChoice, repoId]
  )

  const needsChoice = requiresExplicitSetupChoice && !decision
  // Create re-asks the host so a pending or stale answer can't drop an ask-policy prompt.
  const needsRecheck =
    repoKey !== null && (support !== 'supported' || (setupPolicy === 'ask' && !isSettled))

  /** Asks the host again and returns what Create sends; null when cancelled. */
  const recheck = useCallback(
    async (isCancelled: () => boolean) => {
      const commit = await ask('submit', isCancelled)
      if (!commit) {
        return null
      }
      const checkedConfig = getSetupConfig(selectedRepo, commit.hooks)
      // A choice made for one script must not decide about another.
      const choice = checkedConfig?.command === setupConfig?.command ? decision : keptDecision
      const setup = deriveWorkspaceSetupState(selectedRepo, checkedConfig, choice)
      return {
        resolvedSetupDecision: setup.resolvedSetupDecision,
        needsChoice: setup.requiresExplicitSetupChoice && !choice
      }
    },
    [ask, decision, keptDecision, selectedRepo, setupConfig]
  )

  return {
    setupConfig,
    decision,
    setDecision: chooseDecision,
    keptDecision,
    defaultDecision,
    resolvedSetupDecision,
    requiresExplicitSetupChoice,
    needsChoice,
    shouldWaitForSetupCheck,
    needsRecheck,
    recheck
  }
}
