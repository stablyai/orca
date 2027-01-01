import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useRequiredField } from '@/components/ui/field-error'
import { useCallback, useMemo, useState } from 'react'
import { ArrowUpRight, Check, Plus, Save, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { getDetectedSetupScriptTextareaRows } from '@/components/script-editor/rows/script-textarea-rows'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { SettingsHostScopeUnavailableNotice } from '@/components/settings/host-scope/SettingsHostScopePicker'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { getRepositoryLocalCommandsSectionId } from '../../settings/repository/repository-settings-targets'
import { prepareSetupGuideWorkspaceTour } from '../../contextual-tours/workspace-creation-tour-handoff'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { isRepoInHostScope, useSetupScriptProject } from './use-setup-script-project'

export function setupGuideProjectPrompt(): string {
  return translate(
    'auto.components.feature.wall.FeatureWallSetupWorkflowActions.addProjectFirst',
    "First add a project you'd like to work on."
  )
}

export function promptForSetupGuideProject(openModal: (modal: 'add-repo') => void): void {
  openModal('add-repo')
  toast.message(setupGuideProjectPrompt())
}

export function getSetupGuideGitRepo(
  repos: readonly Repo[],
  activeRepoId: string | null
): Repo | null {
  const activeRepo = activeRepoId
    ? repos.find((entry) => entry.id === activeRepoId && isGitRepoKind(entry))
    : undefined
  return activeRepo ?? repos.find((entry) => isGitRepoKind(entry)) ?? null
}

export function AddReposAction(): React.JSX.Element {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  return (
    <Button type="button" size="sm" className="w-fit gap-2" onClick={() => openModal('add-repo')}>
      <Plus className="size-3.5" />
      {t('auto.components.feature.wall.FeatureWallSetupWorkflowActions.522cce9e33', 'Add project')}
    </Button>
  )
}

export function WorkspacesAction(props: { done: boolean }): React.JSX.Element | null {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  const activeRepoId = useAppStoreKey('activeRepoId')
  const repos = useAppStoreKey('repos')
  const repo = getSetupGuideGitRepo(repos, activeRepoId)
  if (props.done) {
    return null
  }

  return (
    <Button
      type="button"
      size="sm"
      className="w-fit gap-2"
      onClick={() => {
        if (!repo) {
          promptForSetupGuideProject(openModal)
          return
        }
        const tourRequestId = createSetupGuideTourRequestId()
        openModal('new-workspace-composer', {
          initialRepoId: repo.id,
          startsWorkspace: true,
          telemetrySource: 'unknown',
          contextualTourSource: 'setup_guide_parallel_work',
          setupGuideTourRequestId: tourRequestId
        })
        prepareSetupGuideWorkspaceTour(tourRequestId)
      }}
    >
      <ArrowUpRight className="size-3.5" />
      {t('auto.components.feature.wall.FeatureWallSetupWorkflowActions.f0bbf7da77', 'Try it out')}
    </Button>
  )
}

export function SetupScriptAction({
  hostScope
}: {
  hostScope?: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const activeRepoId = useAppStoreKey('activeRepoId')
  const closeModal = appStoreActions.closeModal
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const setSettingsSearchQuery = appStoreActions.setSettingsSearchQuery
  const updateRepo = appStoreActions.updateRepo
  const { announce, message, clear, statusRegion } = useStatusAnnouncement(1800)
  const mountedRef = useMountedRef()
  const [saving, setSaving] = useState(false)
  const [savingRepo, setSavingRepo] = useState<Repo | null>(null)
  const pickedRepo = getSetupGuideGitRepo(
    hostScope ? repos.filter((entry) => isRepoInHostScope(entry, hostScope)) : repos,
    activeRepoId
  )
  const {
    repo,
    isGone,
    isHeld,
    setupScript,
    hostLabel,
    pickedHostLabel,
    projectLine,
    type,
    dropTyped
  } = useSetupScriptProject(pickedRepo, hostScope, saving || message ? savingRepo : null)
  const scriptField = useRequiredField(setupScript)

  const openLocalCommandSettings = useCallback(() => {
    if (!repo) {
      return
    }
    setSettingsSearchQuery('')
    openSettingsTarget({
      pane: 'repo',
      repoId: repo.id,
      hostId: getRepoExecutionHostId(repo),
      sectionId: getRepositoryLocalCommandsSectionId(repo.id)
    })
    closeModal()
    openSettingsPage()
  }, [closeModal, openSettingsPage, openSettingsTarget, repo, setSettingsSearchQuery])

  const handleSaveSetupScript = async (): Promise<void> => {
    if (!repo) {
      return
    }
    if (isGone) {
      toast.error(
        t(
          'setupGuide.setupScript.projectGone',
          'Not saved. {{project}} is no longer available on {{host}}.',
          { project: repo.displayName, host: hostLabel }
        )
      )
      return
    }
    clear()
    setSavingRepo(repo)
    setSaving(true)
    const updated = await updateRepo(
      repo.id,
      { setupScript: setupScript.trim() },
      { hostId: getRepoExecutionHostId(repo), expectedRepo: repo }
    ).finally(() => setSaving(false))
    if (updated) {
      dropTyped()
      announce(
        t(
          'auto.components.feature.wall.FeatureWallSetupWorkflowActions.6299297dac',
          'Setup script saved'
        )
      )
    } else {
      toast.error(
        t(
          'auto.components.feature.wall.FeatureWallSetupWorkflowActions.a7463915b6',
          'Failed to save setup script'
        ),
        {
          description: mountedRef.current
            ? t(
                'setupGuide.setupScript.textKept',
                '{{project}} on {{host}}. Your text is still here.',
                { project: repo.displayName, host: hostLabel }
              )
            : t('setupGuide.setupScript.project', 'For {{project}} on {{host}}', {
                project: repo.displayName,
                host: hostLabel
              })
        }
      )
    }
  }

  if (!repo && hostScope && !hostScope.available) {
    return <SettingsHostScopeUnavailableNotice />
  }
  // Why: disabled inputs with the prerequisite in fine print read as broken; lead with the fix.
  if (!repo) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {hostScope
            ? t(
                'setupGuide.setupScript.noProjectOnHost',
                'No Git project on {{host}} yet. Add one first, then set its setup script.',
                { host: pickedHostLabel }
              )
            : t(
                'auto.components.feature.wall.FeatureWallSetupWorkflowActions.486c2f4d8d',
                'Add a git project first, then configure the setup script for that repository.'
              )}
        </p>
        <AddReposAction />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-sm text-muted-foreground" title={repo.path}>
        {projectLine}
      </p>
      <div className="grid max-w-2xl gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Textarea
          {...scriptField.props}
          variant="code"
          rows={getDetectedSetupScriptTextareaRows(setupScript)}
          spellCheck={false}
          value={setupScript}
          disabled={saving}
          onChange={(event) => {
            clear()
            type(event.target.value)
          }}
          placeholder={t(
            'auto.components.feature.wall.FeatureWallSetupWorkflowActions.5c5b65044e',
            'pnpm install'
          )}
          aria-label={t(
            'auto.components.feature.wall.FeatureWallSetupWorkflowActions.88469e926b',
            'Setup script'
          )}
        />
        <div className="flex items-start gap-2">
          <Button
            type="button"
            size="sm"
            className="gap-2"
            disabled={saving}
            onClick={() => {
              if (scriptField.validate()) {
                void handleSaveSetupScript()
              }
            }}
          >
            {message ? <Check className="size-3.5" /> : <Save className="size-3.5" />}
            {message
              ? t('agentCliUpdate.saved', 'Saved')
              : t(
                  'auto.components.feature.wall.FeatureWallSetupWorkflowActions.14327073cc',
                  'Save'
                )}
          </Button>
          {isHeld ? (
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={dropTyped}>
              {t('setupGuide.setupScript.discard', 'Discard')}
            </Button>
          ) : null}
        </div>
        {statusRegion}
        {scriptField.hint}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-fit gap-2 px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
        disabled={isGone}
        onClick={openLocalCommandSettings}
      >
        <Settings className="size-3.5" />
        {t(
          'auto.components.feature.wall.FeatureWallSetupWorkflowActions.00078a6134',
          'View in settings'
        )}
      </Button>
    </div>
  )
}

export function useSetupTargetWorktree(): Worktree | null {
  const allWorktrees = useAllWorktrees()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  return useMemo(
    () =>
      allWorktrees.find((worktree) => worktree.id === activeWorktreeId) ?? allWorktrees[0] ?? null,
    [activeWorktreeId, allWorktrees]
  )
}

let setupGuideTourRequestSequence = 0

function createSetupGuideTourRequestId(): string {
  setupGuideTourRequestSequence += 1
  return `setup-guide-tour-${setupGuideTourRequestSequence}`
}
