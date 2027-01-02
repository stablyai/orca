import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useRequiredField } from '@/components/ui/field-error'
import { useCallback, useMemo, useState } from 'react'
import { ArrowUpRight, Check, Plus, Save, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { getDetectedSetupScriptTextareaRows } from '@/components/script-editor/rows/script-textarea-rows'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { isSameRepoTarget } from '@/store/repos/repo-host-identity'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import {
  getExecutionHostLabel,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { HostNameBadge } from '@/components/settings/host-scope/SettingsHostBadge'
import { getRepositoryLocalCommandsSectionId } from '../../settings/repository/repository-settings-targets'
import { prepareSetupGuideWorkspaceTour } from '../../contextual-tours/workspace-creation-tour-handoff'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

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

export function SetupScriptAction(): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const activeRepoId = useAppStoreKey('activeRepoId')
  const closeModal = appStoreActions.closeModal
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const setSettingsSearchQuery = appStoreActions.setSettingsSearchQuery
  const updateRepo = appStoreActions.updateRepo
  const repo = getSetupGuideGitRepo(repos, activeRepoId)
  const canConfigure = repo !== null
  const hostId = repo && getRepoExecutionHostId(repo)
  const hostName = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) => {
    if (!hostId || hostId === LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const label = selectExecutionHostDisplayLabel(state, hostId, { t })
    // An unread host's label is its internal id.
    return label === getExecutionHostLabel(hostId) ? null : label
  })
  const [setupScript, setSetupScript] = useState('')

  const { announce, message, clear, statusRegion } = useStatusAnnouncement(1800)
  const [saving, setSaving] = useState(false)
  const scriptField = useRequiredField(setupScript)
  const [seededFromRepo, setSeededFromRepo] = useState<Repo | null>(null)
  if (
    seededFromRepo !== repo &&
    (!seededFromRepo ||
      !repo ||
      !isSameRepoTarget(seededFromRepo, repo) ||
      seededFromRepo.hookSettings?.scripts?.setup !== repo.hookSettings?.scripts?.setup)
  ) {
    setSeededFromRepo(repo)
    setSetupScript(repo?.hookSettings?.scripts?.setup?.trim() ?? '')
  }

  const openLocalCommandSettings = useCallback(() => {
    if (!repo || !isGitRepoKind(repo)) {
      return
    }
    setSettingsSearchQuery('')
    openSettingsTarget({
      pane: 'repo',
      repoId: repo.id,
      sectionId: getRepositoryLocalCommandsSectionId(repo.id)
    })
    closeModal()
    openSettingsPage()
  }, [closeModal, openSettingsPage, openSettingsTarget, repo, setSettingsSearchQuery])

  const handleSaveSetupScript = async (): Promise<void> => {
    if (!repo || !isGitRepoKind(repo)) {
      return
    }
    clear()
    setSaving(true)
    const updated = await updateRepo(
      repo.id,
      { setupScript: setupScript.trim() },
      { hostId: getRepoExecutionHostId(repo), expectedRepo: repo }
    ).finally(() => setSaving(false))
    if (updated) {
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
        )
      )
    }
  }

  // Why: disabled inputs with the prerequisite in fine print read as broken; lead with the fix.
  if (!canConfigure) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {t(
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
      <div className="flex max-w-2xl min-w-0 items-center gap-2 text-sm font-medium">
        <RepoIconGlyph
          repoIcon={repo.repoIcon}
          color={repo.badgeColor}
          className="size-4 shrink-0 text-muted-foreground"
          iconClassName="size-4"
        />
        <span className="min-w-0 truncate" title={repo.displayName}>
          {repo.displayName}
        </span>
        {hostName ? <HostNameBadge name={hostName} title={hostName} /> : null}
      </div>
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
            setSetupScript(event.target.value)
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
            : t('auto.components.feature.wall.FeatureWallSetupWorkflowActions.14327073cc', 'Save')}
        </Button>
        {statusRegion}
        {scriptField.hint}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-fit gap-2 px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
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
