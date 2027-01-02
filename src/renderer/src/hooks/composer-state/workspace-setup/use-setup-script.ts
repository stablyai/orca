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
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStore } from '@/store/index'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import {
  findClientHookRepo,
  withClientSetupSettings
} from '@/store/slices/worktrees/create/client-hook-settings'
import { isSameRepoOnHost, type RepoOnHost } from '../workspace-target/use-is-restored-target'

type CheckPhase = 'background' | 'submit'
type KeptChoice = RepoOnHost & { decision: 'run' | 'skip' }

/** The selected repo's setup script: what its host answered, and whether this workspace runs it. */
export function useSetupScript({
  repoId,
  selectedRepo,
  executionHostId,
  runtimeEnvironmentId,
  support,
  clientSettingsSupport,
  enabled,
  initialChoice,
  isRestoredTarget,
  keepsChoice
}: {
  repoId: string
  selectedRepo: Repo | undefined
  executionHostId: ExecutionHostId | null
  runtimeEnvironmentId: string | null
  support: FolderSetupSupport
  /** Whether the host runs this machine's own script, so its Run/Skip is asked here. */
  clientSettingsSupport: FolderSetupSupport
  /** False while the start page would open a chat instead: then nothing asks the host. */
  enabled: boolean
  /** What a saved draft had chosen, for its own repo. */
  initialChoice: KeptChoice | null
  /** False once a reopened form has been on another repo. */
  isRestoredTarget: boolean
  /** The start page's Run/Skip stands until its user changes it, also after a new answer. */
  keepsChoice: boolean
}) {
  // The newest answer of any repo; it counts only while that repo is the selected one.
  const [answer, setAnswer] = useState<{ repoKey: string; hooks: OrcaHooks | null } | null>(null)
  const [choice, setChoice] = useState<'run' | 'skip' | null>(null)
  const [isPicked, setIsPicked] = useState(false)
  const [keptChoice, setKeptChoice] = useState(initialChoice)
  const keptDecision =
    keepsChoice && keptChoice && isSameRepoOnHost(keptChoice, { repoId, hostId: executionHostId })
      ? keptChoice.decision
      : null
  /** The Skip a reopened dialog starts with, until its user picks. */
  const reopenedChoiceRef = useRef(keepsChoice ? null : initialChoice)
  const pendingCheckRef = useRef<{ key: string; promise: Promise<HookCheckResult> } | null>(null)

  const repoKey = enabled && executionHostId ? JSON.stringify([executionHostId, repoId]) : null
  const readSelectedKey = useLatestHandler(() => repoKey)
  const isChecked = answer?.repoKey === repoKey
  const hooks = isChecked ? answer.hooks : null
  const isCheckPending = repoKey !== null && !isChecked

  const showsClientSettings = clientSettingsSupport === 'supported'
  const clientRepo = useAppStoreKeyWhen(
    showsClientSettings,
    'repos',
    (repos) => (selectedRepo ? findClientHookRepo(repos, selectedRepo) : undefined),
    undefined
  )
  // The settings the host decides with, so what is asked here is what it would refuse to guess.
  const setupRepo = useMemo(
    () => (clientRepo ? withClientSetupSettings(selectedRepo, [clientRepo]) : selectedRepo),
    [clientRepo, selectedRepo]
  )
  const setupConfig = useMemo(
    () => (setupRepo && support === 'supported' ? getSetupConfig(setupRepo, hooks) : null),
    [hooks, setupRepo, support]
  )
  // By value: any save to the project replaces its row, and with it the config.
  const setupKeyOf = useCallback(
    (repo: Repo): string =>
      JSON.stringify([
        getRepoRowIdentity(repo),
        support === 'supported' ? getSetupConfig(repo, hooks) : null,
        repo.hookSettings?.setupRunPolicy ?? 'run-by-default'
      ]),
    [hooks, support]
  )
  const setupKey = setupRepo ? setupKeyOf(setupRepo) : null
  const {
    setupPolicy,
    requiresExplicitSetupChoice,
    resolvedSetupDecision,
    shouldWaitForSetupCheck
  } = deriveWorkspaceSetupState(
    setupRepo,
    setupConfig,
    choice,
    support !== 'unsupported',
    support === 'pending' || clientSettingsSupport === 'pending' || isCheckPending
  )
  const defaultDecision = shouldWaitForSetupCheck
    ? null
    : getDefaultSetupDecision(Boolean(setupConfig), setupPolicy)
  const decision = choice ?? defaultDecision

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

  // Only a new script or policy drops a choice that is not kept; the end of a check does not.
  useEffect(() => {
    const reopened = isRestoredTarget ? reopenedChoiceRef.current : null
    setChoice(keptDecision ?? reopened?.decision ?? null)
    setIsPicked(reopened !== null)
  }, [keptDecision, isRestoredTarget, repoId, setupKey])

  const chooseDecision = useCallback(
    (picked: 'run' | 'skip'): void => {
      setChoice(picked)
      setIsPicked(true)
      if (keepsChoice) {
        setKeptChoice({ repoId, hostId: executionHostId, decision: picked })
      } else {
        reopenedChoiceRef.current = null
      }
    },
    [executionHostId, keepsChoice, repoId]
  )

  const needsChoice = requiresExplicitSetupChoice && !decision
  // Create re-asks the host so a pending or stale answer can't drop an ask-policy prompt.
  const needsRecheck = useCallback(
    (clientSettingsSupported: boolean): boolean =>
      repoKey !== null &&
      (support !== 'supported' ||
        clientSettingsSupported !== showsClientSettings ||
        (setupPolicy === 'ask' && !isChecked)),
    [isChecked, repoKey, setupPolicy, showsClientSettings, support]
  )

  /** Asks the host again and returns what Create sends; null when cancelled. */
  const recheck = useCallback(
    async (isCancelled: () => boolean, clientSettingsSupported: boolean) => {
      if (!repoKey) {
        return null
      }
      const outcome = await readWorkspaceSetupInspection(() => loadHooks('submit'), isCancelled)
      const commit = getComposerSetupInspectionCommit(outcome, 'submit')
      if (!commit) {
        return null
      }
      // Another repo selected by now keeps its own answer and choice; coming back checks again.
      if (readSelectedKey() === repoKey) {
        setAnswer({ repoKey, hooks: commit.hooks })
      }
      const checkedRepo = clientSettingsSupported
        ? withClientSetupSettings(selectedRepo, useAppStore.getState().repos)
        : selectedRepo
      const setup = deriveWorkspaceSetupState(
        checkedRepo,
        getSetupConfig(checkedRepo, commit.hooks),
        decision
      )
      return {
        resolvedSetupDecision: setup.resolvedSetupDecision,
        needsChoice: setup.requiresExplicitSetupChoice && !decision
      }
    },
    [decision, loadHooks, readSelectedKey, repoKey, selectedRepo]
  )

  /** Whether the project's saved script or run policy is no longer the one this render shows. */
  const isSetupChanged = useCallback((): boolean => {
    const rowKey = selectedRepo && getRepoRowIdentity(selectedRepo)
    const { repos } = useAppStore.getState()
    const row = repos.find((repo) => getRepoRowIdentity(repo) === rowKey)
    const saved = showsClientSettings ? withClientSetupSettings(row, repos) : row
    return saved !== undefined && setupKeyOf(saved) !== setupKey
  }, [selectedRepo, setupKey, setupKeyOf, showsClientSettings])

  return {
    setupConfig,
    isSetupChanged,
    decision,
    setDecision: chooseDecision,
    keptDecision,
    /** Whether the user made the decision, also where it equals the default. */
    isPicked,
    defaultDecision,
    resolvedSetupDecision,
    requiresExplicitSetupChoice,
    needsChoice,
    shouldWaitForSetupCheck,
    showsClientSettings,
    needsRecheck,
    recheck
  }
}
