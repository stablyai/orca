import { useEffect, useRef, useState } from 'react'
import { Layers } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { GroupHookCheckResult } from '../../../../../../shared/project/groups/project-group-hooks'
import type {
  HookSettingsChange,
  RepoHookSettings
} from '#shared/workspace-setup/orca-yaml-hook-types'
import { projectGroupMatchesOwnerHost } from '@/store/project-groups/project-group-owner-routing'
import { projectGroupHookOwner } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import {
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { getFolderSourceRepos } from '../../../../../../shared/folder-workspaces/folder-workspace-source-repos'
import { projectGroupSetupExample } from '../../../../../../shared/project/groups/project-group-setup-example'
import { useFolderSetupSupport } from '@/lib/workspace/creation/setup/folder-setup-support'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { applyMultiRepoProjectUpgradeResult } from '@/lib/workspace/project-group-upgrade'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { shallow } from '@/store/shallow'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getFolderWorkspaceAgentLaunchFact } from '@/lib/workspace/creation/folder/folder-workspace-agent-startup'
import { RepositoryHooksSection } from './RepositoryHooksSection'
import { groupHookYamlPresentation } from './repository-hook-settings-draft'
import type {
  ProjectGroupHookSupport,
  ProjectGroupSettingsEntry
} from '@/components/settings/repository/hooks/use-supported-group-hook-settings'

export function ProjectGroupHooksSection({
  group
}: {
  group: ProjectGroupSettingsEntry
}): React.JSX.Element | null {
  return group.hookSupport ? (
    <GroupHooksEditor group={group} support={group.hookSupport} />
  ) : (
    <ObservedGroupHooksSection group={group} />
  )
}

function ObservedGroupHooksSection({ group }: { group: ProjectGroup }): React.JSX.Element | null {
  const owner = projectGroupHookOwner(group)
  const setup = useFolderSetupSupport(owner, PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY)
  const archive = useFolderSetupSupport(owner, PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY)
  return (
    <GroupHooksEditor
      group={group}
      support={{
        setup: setup === 'supported',
        archive: archive === 'supported',
        pending: setup === 'pending' || archive === 'pending'
      }}
    />
  )
}

function GroupHooksEditor({
  group,
  support
}: {
  group: ProjectGroup
  support: ProjectGroupHookSupport
}): React.JSX.Element | null {
  const t = useTranslate()
  const [inspection, setInspection] = useState<GroupHookCheckResult | null>(null)
  const confirmedInspection = useRef<GroupHookCheckResult | null>(null)
  const pendingSave = useRef<Promise<boolean> | null>(null)
  const failedChange = useRef<HookSettingsChange>({})
  const [saving, setSaving] = useState(false)
  const [upgrading, setUpgrading] = useState(false)
  const fieldset = useRef<HTMLFieldSetElement>(null)
  const owner = projectGroupHookOwner(
    inspection ? { ...group, hookSettings: inspection.hookSettings } : group
  )
  const [repos, groups, platform] = useAppStoreWithHostStatuses((state, statuses) => {
    const facts = getFolderWorkspaceAgentLaunchFact(state, statuses, group)
    return [
      state.repos,
      state.projectGroups,
      facts.kind === 'known' ? facts.platform : null
    ] as const
  }, shallow)
  const hostId = getRepoExecutionHostId(group)
  const canInspect = support.setup && (!support.pending || inspection !== null)
  useEffect(() => {
    if (!canInspect) {
      return
    }
    let cancelled = false
    void checkRuntimeGroupHooks(hostId, group.id, { background: true })
      .then((result) => {
        if (!cancelled) {
          confirmedInspection.current = result
          setInspection(result)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hostId, group.id, canInspect])
  if (!owner || !support.setup) {
    return null
  }
  const example = platform
    ? projectGroupSetupExample(getFolderSourceRepos(repos, groups, group), platform)
    : undefined
  const updateHookSettings = (
    hookSettings: RepoHookSettings,
    change: HookSettingsChange
  ): Promise<boolean> => {
    if (!inspection || inspection.unavailable || inspection.status === 'error') {
      return Promise.resolve(false)
    }
    if (fieldset.current) {
      setInspection({ ...inspection, hookSettings })
      setSaving(true)
    }
    // A blur/autosave may already be accepted before the pending fieldset renders.
    const save: Promise<boolean> = (pendingSave.current ?? Promise.resolve()).then(async () => {
      const previous = confirmedInspection.current
      if (!previous) {
        return false
      }
      const ownsInspection = (): boolean =>
        Boolean(fieldset.current) && pendingSave.current === save
      const unsaved = { ...failedChange.current, ...change }
      failedChange.current = {}
      let saved = false
      try {
        saved = await useAppStore.getState().updateProjectGroup(group.id, unsaved, { hostId })
      } catch {
        // A rejected endpoint reply still needs the same owner reconciliation as false.
      }
      if (saved) {
        // The host's answer, which also holds what others saved while this page was open.
        const row = useAppStore
          .getState()
          .projectGroups.find((entry) => projectGroupMatchesOwnerHost(entry, group.id, hostId))
        confirmedInspection.current = {
          ...previous,
          hookSettings: row?.hookSettings ?? hookSettings,
          status: 'ok'
        }
      } else {
        confirmedInspection.current = previous
        if (ownsInspection()) {
          setInspection({ ...previous })
        }
        if (fieldset.current) {
          try {
            const current = await checkRuntimeGroupHooks(hostId, group.id, { background: true })
            confirmedInspection.current =
              current.status !== 'error' && !current.unavailable
                ? current
                : { ...previous, status: 'error' }
          } catch {
            confirmedInspection.current = { ...previous, status: 'error' }
          }
        }
        if (pendingSave.current !== save) {
          // The save already queued behind this one takes its change along.
          failedChange.current = unsaved
        }
        toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
      }
      if (ownsInspection()) {
        setInspection(confirmedInspection.current)
      }
      return saved
    })
    pendingSave.current = save
    void save.finally(() => {
      if (pendingSave.current === save) {
        pendingSave.current = null
        if (fieldset.current) {
          setSaving(false)
        }
      }
    })
    return save
  }
  const yamlPresentation = groupHookYamlPresentation(support.archive)
  const inspectionReady =
    inspection !== null && !inspection.unavailable && inspection.status !== 'error'
  const canUpgradeToMultiRepoProject =
    group.createdFrom === 'folder-scan' &&
    Boolean(group.parentPath) &&
    !group.parentGroupId &&
    !group.connectionId &&
    hostId === LOCAL_EXECUTION_HOST_ID

  const handleUpgradeToMultiRepoProject = async (): Promise<void> => {
    if (upgrading) {
      return
    }
    setUpgrading(true)
    try {
      const result = await window.api.projectGroups.upgradeToMultiRepoProject({
        groupId: group.id
      })
      if (result.upgraded) {
        await applyMultiRepoProjectUpgradeResult(result)
        if (result.sessionRekeyFailed) {
          toast.warning(
            t(
              'settings.projectGroup.upgradedToMultiRepoSessionRekeyWarning',
              'Upgraded "{{name}}" to a Multi-Repo Project, but existing chats could not be re-linked yet. Restart Orca to finish linking them.',
              { name: group.name }
            )
          )
        } else {
          toast.success(
            t(
              'settings.projectGroup.upgradedToMultiRepo',
              'Upgraded "{{name}}" to a Multi-Repo Project',
              { name: group.name }
            )
          )
        }
      } else {
        toast.info(
          t(
            'settings.projectGroup.upgradeUnavailable',
            'This group has no local repositories to upgrade.'
          )
        )
      }
      setUpgrading(false)
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
      setUpgrading(false)
    }
  }

  return (
    <div className="min-w-0 space-y-5">
      {canUpgradeToMultiRepoProject ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/50 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Layers className="size-3.5 text-muted-foreground" />
              <span>
                {t('settings.projectGroup.upgradeBannerTitle', 'Upgrade to Multi-Repo Project')}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.projectGroup.upgradeBannerDescription',
                'Convert this folder group into a single Multi-Repo Project with coordinated worktrees and unified Source Control. Your custom hooks and workspaces are preserved.'
              )}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={upgrading}
            onClick={() => void handleUpgradeToMultiRepoProject()}
          >
            {t('settings.projectGroup.upgradeButton', 'Upgrade to Multi-Repo Project')}
          </Button>
        </div>
      ) : null}
      <fieldset
        ref={fieldset}
        disabled={support.pending || !inspectionReady || saving}
        className="min-w-0"
      >
        <RepositoryHooksSection
          repo={owner}
          showArchive={yamlPresentation.archive}
          yamlPresentation={yamlPresentation}
          yamlHooks={inspection?.hooks ?? null}
          hasHooksFile={inspection?.hasHooks ?? false}
          hooksInspectionReady={inspectionReady}
          mayNeedUpdate={inspection?.mayNeedUpdate ?? false}
          copiedTemplate={false}
          onCopyTemplate={() => void window.api.ui.writeClipboardText(yamlPresentation.template)}
          setupExample={example}
          onUpdateHookSettings={updateHookSettings}
        />
      </fieldset>
    </div>
  )
}
