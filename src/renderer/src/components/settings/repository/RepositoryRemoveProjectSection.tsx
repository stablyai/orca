import { useId, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { SettingsProjectRemovalScope } from '../navigation/settings-project-list'
import { getSettingsCheckoutFolderName } from '../navigation/settings-checkout-list'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  ProjectRemovalConfirmField,
  normalizeProjectRemovalConfirmName,
  typedProjectNameMatches
} from '@/components/sidebar/workspace-actions/deletion/ProjectRemovalConfirmField'
import { RemovedProjectLosses } from './RemovedProjectLosses'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import type { SettingsSearchEntry } from '../search/settings-search'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { countOpenTerminalTabs } from '@/store/repos/repo-worktree-ids'
import { removedTwinEntityIds } from '@/store/repos/removed-twin-entity-ids'
import { projectRemovalTargets } from '@/components/sidebar/workspace-actions/deletion/removal-unsaved-files'
import { getRecipeVmRemovalTargets } from '@/store/repos/recipe-vm-project-removal'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type RemovedHostGroup = { hostId: ExecutionHostId; label: string; setups: ProjectHostSetup[] }

function getRemoveProjectDescription(
  scope: SettingsProjectRemovalScope,
  t: Translate = translate
): string {
  if (scope === 'checkout') {
    return t(
      'auto.components.settings.RepositoryPane.removeProjectCheckout',
      'Remove this checkout from Orca. Other checkouts of this project stay.'
    )
  }
  return t(
    'auto.components.settings.RepositoryPane.removeProjectAllHosts',
    'Remove this project from Orca on all configured hosts.'
  )
}

function selectSetupHostLabel(state: AppState, setup: ProjectHostSetup, t: Translate): string {
  const label = selectExecutionHostDisplayLabel(state, setup.hostId, {
    sshEnvironmentId: setup.runtimeOwnerEnvironmentId ?? null,
    t
  })
  const parsed = parseExecutionHostId(setup.hostId)
  const rawId =
    parsed?.kind === 'runtime'
      ? parsed.environmentId
      : parsed?.kind === 'ssh'
        ? parsed.targetId
        : null
  // An unlabeled host falls back to its raw id, which users can't recognize.
  return label === rawId
    ? t('auto.components.settings.RepositoryRemoveProjectSection.unknownHost', 'Unknown host')
    : label
}

// Group by host, not label: two machines can share a display name.
function groupSetupsByHost(
  setups: readonly ProjectHostSetup[],
  hostLabels: readonly string[]
): RemovedHostGroup[] {
  const groups = new Map<ExecutionHostId, RemovedHostGroup>()
  setups.forEach((setup, index) => {
    const group = groups.get(setup.hostId)
    if (group) {
      group.setups.push(setup)
    } else {
      groups.set(setup.hostId, {
        hostId: setup.hostId,
        label: hostLabels[index] ?? '',
        setups: [setup]
      })
    }
  })
  return [...groups.values()]
}

function RemovedCheckoutList({ groups }: { groups: RemovedHostGroup[] }): React.JSX.Element {
  return (
    <ul className="space-y-2">
      {groups.map((group) => (
        <li key={group.hostId} className="space-y-0.5">
          <div className="text-xs font-medium break-words text-foreground">{group.label}</div>
          {group.setups.map((setup) => (
            <div key={setup.id} className="break-all font-mono text-xs text-muted-foreground">
              {setup.path}
            </div>
          ))}
        </li>
      ))}
    </ul>
  )
}

function countSetupTerminalTabs(state: AppState, setups: readonly ProjectHostSetup[]): number {
  const targets = projectRemovalTargets(state, setups)
  return countOpenTerminalTabs(
    state,
    targets.map(({ id }) => id),
    removedTwinEntityIds(state, targets)
  )
}

export function RepositoryRemoveProjectSection({
  repo,
  setups,
  removalScope,
  searchEntry,
  forceVisible,
  removeProject,
  onClose
}: {
  repo: Repo
  setups: readonly ProjectHostSetup[]
  removalScope: SettingsProjectRemovalScope
  searchEntry?: SettingsSearchEntry
  forceVisible: boolean
  removeProject: () => void
  onClose?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [dialogOpen, setDialogOpen] = useState(!searchEntry)
  const [typedName, setTypedName] = useState('')
  const confirmFormId = useId()
  const confirmTargetName = normalizeProjectRemovalConfirmName(
    searchEntry ? repo.displayName : getSettingsCheckoutFolderName(setups[0])
  )
  const requiresTypedConfirmation = confirmTargetName.length > 0
  const isNameConfirmed =
    !requiresTypedConfirmation || typedProjectNameMatches(typedName, confirmTargetName)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => typedName !== '')
  const closeDialog = () => {
    setDialogOpen(false)
    setTypedName('')
    onClose?.()
  }
  // Read once on open: a live subscription would walk every tab on each store write.
  const [openTerminalCount, setOpenTerminalCount] = useState(() =>
    searchEntry ? 0 : countSetupTerminalTabs(useAppStore.getState(), setups)
  )
  const hostLabels = useAppStore(
    useShallow((state) => setups.map((setup) => selectSetupHostLabel(state, setup, t)))
  )
  // Select only these repos' lists so writes to other repos don't re-render this pane.
  const setupWorktrees = useAppStore(
    useShallow((state) => setups.map((setup) => selectWorktreesByRepo(state)[setup.repoId]))
  )
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  // Removal can destroy a recipe VM, where "files stay on disk" would be false.
  const removesRecipeVm = useMemo(
    () =>
      setups.some(
        (setup, index) =>
          getRecipeVmRemovalTargets(
            {
              worktreesByRepo: { [setup.repoId]: setupWorktrees[index] ?? [] },
              runtimeEnvironments
            },
            { id: setup.repoId, connectionId: setup.connectionId },
            setup.hostId
          ) !== null
      ),
    [setups, setupWorktrees, runtimeEnvironments]
  )
  const groups = useMemo(() => groupSetupsByHost(setups, hostLabels), [setups, hostLabels])
  const hostCount = new Set(setups.map((setup) => setup.hostId)).size
  const description = getRemoveProjectDescription(removalScope, t)

  const filesNote = removesRecipeVm
    ? t(
        'auto.components.settings.RepositoryRemoveProjectSection.filesNoteVmRecipe',
        'VM recipes decide whether their environments and files are deleted.'
      )
    : t(
        'auto.components.settings.RepositoryRemoveProjectSection.filesNote',
        'Files stay on disk, so you can add it again later.'
      )
  const summary = [
    t('auto.components.settings.RepositoryRemoveProjectSection.hostCount', '{{count}} hosts', {
      count: hostCount,
      defaultValue_one: '{{count}} host'
    }),
    t(
      'auto.components.settings.RepositoryRemoveProjectSection.checkoutCount',
      '{{count}} checkouts',
      { count: setups.length, defaultValue_one: '{{count}} checkout' }
    )
  ].join(' · ')

  const confirmRemove = (): void => {
    if (!isNameConfirmed) {
      return
    }
    // Terminals opened elsewhere while confirming must be shown before they are closed.
    const currentTerminalCount = countSetupTerminalTabs(useAppStore.getState(), setups)
    if (currentTerminalCount > openTerminalCount) {
      setOpenTerminalCount(currentTerminalCount)
      return
    }
    closeDialog()
    removeProject()
  }

  const card = searchEntry ? (
    <SettingsGroup title={t('settings.project.dangerZone', 'Danger Zone')}>
      <SearchableSetting
        title={searchEntry.title}
        description={searchEntry.description}
        keywords={searchEntry.keywords}
        className="space-y-2 py-3"
        forceVisible={forceVisible}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="text-sm">{description}</p>
            <p className="text-xs text-muted-foreground">{filesNote}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setOpenTerminalCount(countSetupTerminalTabs(useAppStore.getState(), setups))
              setTypedName('')
              setDialogOpen(true)
            }}
          >
            {t('auto.components.settings.RepositoryRemoveProjectSection.removeButton', 'Remove…')}
          </Button>
        </div>
        {groups.length > 0 ? (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="xs" className="-ml-2">
                {summary}
                <ChevronRight className="transition-transform in-data-[state=open]:rotate-90" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="pt-2 pl-4">
                <RemovedCheckoutList groups={groups} />
              </div>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </SearchableSetting>
    </SettingsGroup>
  ) : null

  return (
    <>
      {card}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => (open ? setDialogOpen(true) : closeDialog())}
      >
        <DialogContent
          size="confirm"
          surface="security"
          scrollable
          onPointerDownOutside={guardOutsideDismiss}
          onInteractOutside={guardOutsideDismiss}
        >
          <DialogHeader>
            <DialogTitle>
              {t(
                'auto.components.settings.RepositoryRemoveProjectSection.dialogTitle',
                'Remove {{name}}?',
                { name: searchEntry ? repo.displayName : getSettingsCheckoutFolderName(setups[0]) }
              )}
            </DialogTitle>
            <DialogDescription asChild>
              <div>
                <p>
                  {description} {filesNote}
                </p>
                {/* Stays mounted while empty, so a count raised by the recount is announced. */}
                <div aria-live="polite" aria-atomic="true">
                  {openTerminalCount > 0 ? (
                    <p className="mt-3 font-medium text-foreground">
                      {t(
                        'auto.components.settings.RepositoryRemoveProjectSection.terminalWarning',
                        '{{count}} open terminals in this project will be closed.',
                        {
                          count: openTerminalCount,
                          defaultValue_one:
                            '{{count}} open terminal in this project will be closed.'
                        }
                      )}
                    </p>
                  ) : null}
                  <RemovedProjectLosses setups={setups} />
                </div>
              </div>
            </DialogDescription>
          </DialogHeader>
          {groups.length > 0 ? (
            <div className="scrollbar-sleek max-h-64 overflow-y-auto rounded-md border border-border p-3">
              <RemovedCheckoutList groups={groups} />
            </div>
          ) : null}
          {requiresTypedConfirmation ? (
            <ProjectRemovalConfirmField
              formId={confirmFormId}
              expectedName={confirmTargetName}
              value={typedName}
              onChange={setTypedName}
              onSubmit={confirmRemove}
            />
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={closeDialog}>
              {t('auto.components.settings.RepositoryRemoveProjectSection.cancel', 'Cancel')}
            </Button>
            <Button
              type={requiresTypedConfirmation ? 'submit' : 'button'}
              form={requiresTypedConfirmation ? confirmFormId : undefined}
              variant="destructive"
              size="sm"
              disabled={!isNameConfirmed}
              onClick={requiresTypedConfirmation ? undefined : confirmRemove}
            >
              {t('auto.components.settings.RepositoryRemoveProjectSection.confirm', 'Remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
