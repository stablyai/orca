import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { toast } from 'sonner'
import { useAppStoreKey, useAppStoreEntry } from '@/store/use-app-store-keys'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  formatCandidateProvenance,
  formatCandidateSource,
  getDetectedSetupPreviewContent,
  isSilentSetupScriptPromptState
} from '@/runtime/repo-hooks/setup-script-prompt'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { SetupScriptImportCandidate } from '../../../../../shared/workspace-setup/setup-script-imports'
import { buildSetupScriptPromptActionTelemetry } from '#shared/telemetry/setup-script-telemetry'
import { showSavedInProjectSettingsToast } from './SetupScriptPromptToast'
import { openSetupScriptSettings } from './open-setup-script-settings'
import { trackSetupScriptPromptExposure } from './setup-script-prompt-exposure-telemetry'
import {
  findSetupScriptPromptRepo,
  hasSecondWorktreeForRepo,
  isSharedSetupIgnored,
  markSetupScriptPromptSaved,
  type SetupScriptDraftEdit,
  type SetupScriptPromptState
} from './setup-script-prompt-render-state'
import { useSetupScriptPromptRevalidation } from './useSetupScriptPromptRevalidation'
import { useSetupScriptPromptInspection } from './useSetupScriptPromptInspection'
import { useSetupScriptPromptDismissal } from './useSetupScriptPromptDismissal'
import { invalidateCachedSetupScriptPromptState } from './setup-script-prompt-inspection-cache'
import { useRenderedSetupScriptPromptState } from './useRenderedSetupScriptPromptState'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'
import { useUnifiedIntroShowing } from '../unified-intro/launcher-intro'

const SetupScriptPromptCardShell = lazy(() =>
  import('./SetupScriptPromptCardShell').then((module) => ({
    default: module.SetupScriptPromptCardShell
  }))
)

function SetupScriptPromptCard(): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const sidebarOpen = useAppStoreKey('sidebarOpen')
  const introShowing = useUnifiedIntroShowing()
  const repos = useAppStoreKey('repos')
  const activeRepoId = useAppStoreKey('activeRepoId')
  const activeWorktree = useWorktreeById(useAppStoreKey('activeWorktreeId'))
  const settings = useAppStoreKey('settings')
  const { updateRepo, openSettingsPage, openSettingsTarget, setSettingsSearchQuery } =
    appStoreActions
  const [promptState, setPromptState] = useState<SetupScriptPromptState | null>(null)
  const [setupDraftEdit, setSetupDraftEdit] = useState<SetupScriptDraftEdit | null>(null)
  const [importingRepoHostIdentity, setImportingRepoHostIdentity] = useState<string | null>(null)
  const [inspectionRetryKey, setInspectionRetryKey] = useState(0)
  const trackedPromptKeysRef = useRef<Set<string>>(new Set())
  const mountedRef = useMountedRef()

  const activeRepo = useMemo(
    () => findSetupScriptPromptRepo({ repos, activeRepoId, activeWorktree, settings }),
    [activeRepoId, activeWorktree, repos, settings]
  )
  const activeRepoHostIdentity = activeRepo ? getRepoHostIdentity(activeRepo) : null
  const { dismissed, recipeSourceIdentity } = useSetupScriptPromptDismissal(activeRepo)
  const activeWorktrees = useAppStoreEntry(
    'worktreesByRepo',
    dismissed ? null : (activeRepo?.id ?? null)
  )
  const hasSecondWorktree = useMemo(
    () => activeRepo && hasSecondWorktreeForRepo(activeWorktrees, activeRepo),
    [activeWorktrees, activeRepo]
  )
  const editedSetupDraft =
    setupDraftEdit?.repoHostIdentity === activeRepoHostIdentity ? setupDraftEdit.draft : null

  const waitingForWorktree = !hasSecondWorktree && editedSetupDraft === null
  const isSuppressed = dismissed || !activeRepo || waitingForWorktree

  useSetupScriptPromptInspection({
    activeRepo,
    isDismissed: dismissed,
    waitingForWorktree,
    sidebarOpen,
    settings,
    inspectionRetryKey,
    setPromptState,
    setSetupDraftEdit
  })

  const handleSetupDraftChange = useCallback(
    (draft: string) => {
      if (activeRepoHostIdentity) {
        setSetupDraftEdit({ repoHostIdentity: activeRepoHostIdentity, draft })
      }
    },
    [activeRepoHostIdentity]
  )

  const openLocalCommandSettings = useCallback(
    (repoId: string, hostId: ReturnType<typeof getRepoExecutionHostId>) =>
      openSetupScriptSettings({
        repoId,
        hostId,
        setSettingsSearchQuery,
        openSettingsTarget,
        openSettingsPage
      }),
    [openSettingsPage, openSettingsTarget, setSettingsSearchQuery]
  )

  const handleRetryInspection = useCallback(() => {
    setInspectionRetryKey((value) => value + 1)
  }, [])

  useSetupScriptPromptRevalidation({
    activeRepo,
    isDismissed: isSuppressed,
    sidebarOpen,
    promptState,
    requestRevalidation: handleRetryInspection
  })

  useEffect(() => {
    if (
      !sidebarOpen ||
      introShowing ||
      !activeRepo ||
      !isGitRepoKind(activeRepo) ||
      isSuppressed ||
      promptState?.repoId !== activeRepo.id ||
      promptState.repoHostIdentity !== activeRepoHostIdentity ||
      promptState.status !== 'ok' ||
      promptState.hasEffectiveSetup
    ) {
      return
    }

    trackSetupScriptPromptExposure({
      repoId: activeRepo.id,
      repoHostIdentity: activeRepoHostIdentity,
      promptState,
      trackedPromptKeys: trackedPromptKeysRef.current
    })
  }, [activeRepo, activeRepoHostIdentity, introShowing, isSuppressed, promptState, sidebarOpen])

  const handleConfigure = useCallback(() => {
    if (!activeRepo) {
      return
    }
    if (
      promptState?.repoId === activeRepo.id &&
      promptState.repoHostIdentity === activeRepoHostIdentity &&
      promptState.status === 'ok' &&
      !promptState.hasEffectiveSetup
    ) {
      track(
        'setup_script_prompt_action',
        buildSetupScriptPromptActionTelemetry({
          action: 'configure_clicked',
          candidate: promptState.candidate,
          hasSharedHooks: promptState.hasSharedHooks
        })
      )
    }
    openLocalCommandSettings(activeRepo.id, getRepoExecutionHostId(activeRepo))
  }, [activeRepo, activeRepoHostIdentity, openLocalCommandSettings, promptState])

  const handleDismiss = useCallback(() => {
    if (activeRepo && activeRepoHostIdentity) {
      if (
        promptState?.repoId === activeRepo.id &&
        promptState.repoHostIdentity === activeRepoHostIdentity &&
        promptState.status === 'ok' &&
        !promptState.hasEffectiveSetup
      ) {
        track(
          'setup_script_prompt_action',
          buildSetupScriptPromptActionTelemetry({
            action: 'dismissed',
            candidate: promptState.candidate,
            hasSharedHooks: promptState.hasSharedHooks
          })
        )
      }
      appStoreActions.dismissSetupScriptPrompt(activeRepoHostIdentity)
      if (recipeSourceIdentity) {
        appStoreActions.dismissSetupScriptPrompt(recipeSourceIdentity)
      }
    }
  }, [activeRepo, activeRepoHostIdentity, promptState, recipeSourceIdentity])

  const saveSetupCandidate = useCallback(
    async (input: {
      candidate: SetupScriptImportCandidate
      hasSharedHooks: boolean
      actionPrefix: 'save_detected_setup' | 'import'
      editedBeforeSave?: boolean
    }) => {
      const { candidate, hasSharedHooks, actionPrefix, editedBeforeSave } = input
      if (!activeRepo) {
        return
      }
      const importedRepoHostIdentity = getRepoHostIdentity(activeRepo)
      const importedHostId = getRepoExecutionHostId(activeRepo)
      setImportingRepoHostIdentity(importedRepoHostIdentity)
      await runWithFinally(
        async () => {
          try {
            const importedRepoId = activeRepo.id
            const { setup, archive, devcontainerCommands } = candidate
            const didUpdate = await updateRepo(
              activeRepo.id,
              { importedSetup: { setup, archive, devcontainerCommands, hasSharedHooks } },
              { hostId: importedHostId }
            )
            if (!didUpdate) {
              track(
                'setup_script_prompt_action',
                buildSetupScriptPromptActionTelemetry({
                  action:
                    actionPrefix === 'save_detected_setup'
                      ? 'save_detected_setup_failed'
                      : 'import_failed',
                  candidate,
                  hasSharedHooks,
                  editedBeforeSave
                })
              )
              if (mountedRef.current) {
                toast.error(
                  translate(
                    'auto.components.sidebar.SetupScriptPromptCard.888b83bf78',
                    'Failed to save setup script'
                  )
                )
              }
              return
            }
            track(
              'setup_script_prompt_action',
              buildSetupScriptPromptActionTelemetry({
                action:
                  actionPrefix === 'save_detected_setup'
                    ? 'save_detected_setup_completed'
                    : 'import_completed',
                candidate,
                hasSharedHooks,
                editedBeforeSave
              })
            )
            invalidateCachedSetupScriptPromptState(importedRepoHostIdentity)
            if (actionPrefix === 'save_detected_setup') {
              if (mountedRef.current) {
                setPromptState((current) =>
                  markSetupScriptPromptSaved(current, importedRepoHostIdentity)
                )
                showSavedInProjectSettingsToast({
                  onOpenSettings: () => openLocalCommandSettings(importedRepoId, importedHostId),
                  description: translate(
                    'auto.components.sidebar.SetupScriptPromptCard.a49196d538',
                    'Runs when Orca creates a new worktree.'
                  )
                })
              }
              return
            }
            if (mountedRef.current) {
              setPromptState((current) =>
                markSetupScriptPromptSaved(current, importedRepoHostIdentity)
              )
              // Skipped fields were listed in the review dialog before saving; the toast only confirms.
              showSavedInProjectSettingsToast({
                onOpenSettings: () => openLocalCommandSettings(importedRepoId, importedHostId),
                description: translate(
                  'auto.components.sidebar.SetupScriptPromptCard.savedSetupCommand',
                  'Saved the setup command.'
                )
              })
            }
          } catch (error) {
            track(
              'setup_script_prompt_action',
              buildSetupScriptPromptActionTelemetry({
                action:
                  actionPrefix === 'save_detected_setup'
                    ? 'save_detected_setup_failed'
                    : 'import_failed',
                candidate,
                hasSharedHooks,
                editedBeforeSave
              })
            )
            console.warn('[setup-script-prompt] Failed to save setup script:', error)
            if (mountedRef.current) {
              toast.error(
                translate(
                  'auto.components.sidebar.SetupScriptPromptCard.888b83bf78',
                  'Failed to save setup script'
                )
              )
            }
          }
        },
        () => {
          if (mountedRef.current) {
            setImportingRepoHostIdentity((current) =>
              current === importedRepoHostIdentity ? null : current
            )
          }
        }
      )
    },
    [activeRepo, mountedRef, openLocalCommandSettings, updateRepo]
  )

  const handleImport = useCallback(async () => {
    if (!activeRepo || promptState?.status !== 'ok' || !promptState.candidate) {
      return
    }
    const isPackageManagerCandidate = promptState.candidate.provider === 'package-manager'
    const setupDraft = editedSetupDraft ?? promptState.candidate.setup
    const actionPrefix = isPackageManagerCandidate ? 'save_detected_setup' : 'import'
    const editedBeforeSave =
      isPackageManagerCandidate && setupDraft.trim() !== promptState.candidate.setup.trim()
    const candidate = isPackageManagerCandidate
      ? { ...promptState.candidate, setup: setupDraft.trim() }
      : promptState.candidate
    if (!candidate.setup) {
      if (!isPackageManagerCandidate) {
        toast.error(
          translate(
            'auto.components.sidebar.SetupScriptPromptCard.70715947fb',
            'Setup script cannot be empty'
          )
        )
      }
      return
    }
    if (actionPrefix === 'save_detected_setup') {
      track(
        'setup_script_prompt_action',
        buildSetupScriptPromptActionTelemetry({
          action: 'save_detected_setup_clicked',
          candidate,
          hasSharedHooks: promptState.hasSharedHooks,
          editedBeforeSave
        })
      )
    }
    await saveSetupCandidate({
      candidate,
      hasSharedHooks: promptState.hasSharedHooks,
      actionPrefix,
      editedBeforeSave: isPackageManagerCandidate ? editedBeforeSave : undefined
    })
  }, [activeRepo, editedSetupDraft, promptState, saveSetupCandidate])

  // Hide rather than unmount during the unified sidebar walkthrough so unsaved edits survive.
  const promptTargetHidden =
    !sidebarOpen ||
    introShowing ||
    !activeRepo ||
    !activeRepoHostIdentity ||
    !isGitRepoKind(activeRepo) ||
    isSuppressed
  const renderedPromptState = useRenderedSetupScriptPromptState({
    promptState,
    activeRepoId: activeRepo?.id ?? null,
    activeRepoHostIdentity,
    promptTargetHidden
  })

  if (
    promptTargetHidden ||
    !activeRepo ||
    !renderedPromptState ||
    (renderedPromptState.status === 'ok' && renderedPromptState.hasEffectiveSetup) ||
    isSilentSetupScriptPromptState(renderedPromptState)
  ) {
    return null
  }

  const isInspectionError = renderedPromptState.status === 'error'
  const candidate = renderedPromptState.status === 'ok' ? renderedPromptState.candidate : null
  const isPackageManagerSuggestion = candidate?.provider === 'package-manager'
  const sharedSetupIgnored = isSharedSetupIgnored(renderedPromptState, activeRepo)
  const candidateSource = candidate ? formatCandidateSource(candidate, t) : null
  const candidateProvenance = candidate ? formatCandidateProvenance(candidate) : null
  const detectedSetupPreview = candidate
    ? getDetectedSetupPreviewContent(candidate, editedSetupDraft ?? candidate.setup)
    : null

  return (
    <Suspense fallback={null}>
      <SetupScriptPromptCardShell
        repoBadgeColor={activeRepo.badgeColor}
        repoDisplayName={activeRepo.displayName}
        isInspectionError={isInspectionError}
        sharedSetupIgnored={sharedSetupIgnored}
        isPackageManagerSuggestion={Boolean(isPackageManagerSuggestion && candidate)}
        candidateSource={candidateSource}
        candidateProvenance={candidateProvenance}
        detectedSetupPreview={detectedSetupPreview}
        isImporting={importingRepoHostIdentity === activeRepoHostIdentity}
        renderedStateOk={renderedPromptState.status === 'ok'}
        onDismiss={handleDismiss}
        onRetryInspection={handleRetryInspection}
        onConfigure={handleConfigure}
        onImport={() => void handleImport()}
        onSetupDraftChange={handleSetupDraftChange}
      />
    </Suspense>
  )
}

export default React.memo(SetupScriptPromptCard)
