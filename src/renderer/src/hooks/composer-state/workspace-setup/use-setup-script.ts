import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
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
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import { keptSetupChoiceFor, type KeptSetupChoice } from './kept-setup-choice'

type CheckPhase = 'background' | 'submit'

/** The selected repo's setup script: what its host answered, and whether this workspace runs it. */
export function useSetupScript({
  repoId,
  selectedRepo,
  repos,
  executionHostId,
  runtimeEnvironmentId,
  support,
  enabled,
  initialChoice,
  keepsChoice
}: {
  repoId: string
  selectedRepo: Repo | undefined
  /** Every copy, to tell which one an older draft's choice is for. */
  repos: readonly Repo[]
  executionHostId: ExecutionHostId | null
  runtimeEnvironmentId: string | null
  support: FolderSetupSupport
  /** False while the start page would open a chat instead: then nothing asks the host. */
  enabled: boolean
  /** What a saved draft had chosen, for its own repo. */
  initialChoice: KeptSetupChoice | null
  /** The start page's Run/Skip stands until its user changes it, also after a new answer. */
  keepsChoice: boolean
}) {
  // The newest answer of any repo; it counts only while that repo is the selected one.
  const [answer, setAnswer] = useState<{ repoKey: string; hooks: OrcaHooks | null } | null>(null)
  const [decision, setDecision] = useState<'run' | 'skip' | null>(null)
  const [lastKeptChoice, setKeptChoice] = useState(initialChoice)
  const keptChoice = keptSetupChoiceFor(lastKeptChoice, repoId, selectedRepo, repos)
  const keptDecision = keptChoice?.decision
  const rowKey = selectedRepo && getRepoRowIdentity(selectedRepo)
  const pendingCheckRef = useRef<{ key: string; promise: Promise<HookCheckResult> } | null>(null)

  const repoKey = enabled && executionHostId ? JSON.stringify([executionHostId, repoId]) : null
  const isChecked = answer?.repoKey === repoKey
  const hooks = isChecked ? answer.hooks : null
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
    (phase: CheckPhase): Promise<HookCheckResult> => {
      if (!executionHostId) {
        return Promise.reject(new Error('The project host is unknown.'))
      }
      // A submit must not reuse the open-time check's stopped-distro refusal.
      const key = JSON.stringify([executionHostId, repoId, phase])
      const pending = pendingCheckRef.current
      if (pending?.key === key) {
        return pending.promise
      }
      const promise = checkRuntimeHooks(executionHostId, repoId, {
        background: phase === 'background'
      }).catch((error: unknown) => {
        // Evict rejected checks so transient errors can retry.
        if (pendingCheckRef.current?.promise === promise) {
          pendingCheckRef.current = null
        }
        throw error
      })
      pendingCheckRef.current = { key, promise }
      return promise
    },
    [executionHostId, repoId]
  )

  useEffect(() => {
    // Folder projects have setup scripts too; hosts without folder setup report none for them.
    if (!repoKey) {
      return
    }
    let cancelled = false
    // Opening the composer is not a user act on the repo's WSL distro; Create checks again.
    void readWorkspaceSetupInspection(
      () => loadHooks('background'),
      () => cancelled
    ).then((outcome) => {
      const commit = getComposerSetupInspectionCommit(outcome, 'background')
      if (commit && !cancelled) {
        setAnswer({ repoKey, hooks: commit.hooks })
      }
    })
    return () => {
      cancelled = true
    }
  }, [
    loadHooks,
    repoKey,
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
        setKeptChoice({ repoId, decision: choice, rowKey })
      }
    },
    [keepsChoice, repoId, rowKey]
  )

  const needsChoice = requiresExplicitSetupChoice && !decision
  // Create re-asks the host so a pending or stale answer can't drop an ask-policy prompt.
  const needsRecheck =
    repoKey !== null && (support !== 'supported' || (setupPolicy === 'ask' && !isChecked))

  /** Asks the host again and returns what Create sends; null when cancelled. */
  const recheck = useCallback(
    async (isCancelled: () => boolean) => {
      if (!repoKey) {
        return null
      }
      const outcome = await readWorkspaceSetupInspection(() => loadHooks('submit'), isCancelled)
      const commit = getComposerSetupInspectionCommit(outcome, 'submit')
      if (!commit) {
        return null
      }
      // Stored even if another repo is selected by now: coming back uses it.
      setAnswer({ repoKey, hooks: commit.hooks })
      const setup = deriveWorkspaceSetupState(
        selectedRepo,
        getSetupConfig(selectedRepo, commit.hooks),
        decision
      )
      return {
        resolvedSetupDecision: setup.resolvedSetupDecision,
        needsChoice: setup.requiresExplicitSetupChoice && !decision
      }
    },
    [decision, loadHooks, repoKey, selectedRepo]
  )

  return {
    setupConfig,
    decision,
    setDecision: chooseDecision,
    keptChoice,
    defaultDecision,
    resolvedSetupDecision,
    requiresExplicitSetupChoice,
    needsChoice,
    shouldWaitForSetupCheck,
    needsRecheck,
    recheck
  }
}
