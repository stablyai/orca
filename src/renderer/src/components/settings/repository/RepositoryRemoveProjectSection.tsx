import { useId, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getSettingsSetupCheckoutKey,
  type SettingsProjectRemovalScope
} from '../navigation/settings-project-list'
import { getSettingsCheckoutFolderName } from '../navigation/settings-checkout-list'
import { Button } from '../../ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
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

function RemovedCheckoutList({
  groups,
  onRemoveCheckout
}: {
  groups: RemovedHostGroup[]
  onRemoveCheckout?: (setup: ProjectHostSetup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  const removeLabel = t(
    'auto.components.settings.RepositoryRemoveProjectSection.removeButton',
    'Remove…'
  )
  return (
    <ul className="space-y-2">
      {groups.map((group, groupIndex) => {
        const hostLabelId = `${listId}-host-${groupIndex}`
        return (
          <li key={group.hostId} className="space-y-0.5">
            <div id={hostLabelId} className="text-xs font-medium break-words text-foreground">
              {group.label}
            </div>
            {group.setups.map((setup, setupIndex) => {
              const checkoutKey = getSettingsSetupCheckoutKey(setup)
              if (!onRemoveCheckout || setup.repoId.trim().length === 0) {
                return (
                  <div
                    key={checkoutKey}
                    className="break-all font-mono text-xs text-muted-foreground"
                  >
                    {setup.path}
                  </div>
                )
              }
              const pathId = `${listId}-path-${groupIndex}-${setupIndex}`
              return (
                <div key={checkoutKey} className="flex items-center justify-between gap-3 py-0.5">
                  <span
                    id={pathId}
                    className="min-w-0 break-all font-mono text-xs text-muted-foreground"
                  >
                    {setup.path}
                  </span>
                  <Button
                    type="button"
                    variant="ghost-muted-destructive"
                    size="xs"
                    className="-mr-2 shrink-0"
                    aria-describedby={`${hostLabelId} ${pathId}`}
                    onClick={() => onRemoveCheckout(setup)}
                  >
                    {removeLabel}
                  </Button>
                </div>
              )
            })}
          </li>
        )
      })}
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

function RemoveProjectDangerZoneCard({
  searchEntry,
  forceVisible,
  description,
  filesNote,
  summary,
  groups,
  selectedCheckout,
  selectedCheckoutHostLabel,
  onRequestRemoveProject,
  onRequestRemoveCheckout
}: {
  searchEntry: SettingsSearchEntry
  forceVisible: boolean
  description: string
  filesNote: string
  summary: string
  groups: RemovedHostGroup[]
  selectedCheckout: ProjectHostSetup | null
  selectedCheckoutHostLabel: string
  onRequestRemoveProject: () => void
  onRequestRemoveCheckout?: (setup: ProjectHostSetup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const selectedCheckoutDescriptionId = useId()
  const removeLabel = t(
    'auto.components.settings.RepositoryRemoveProjectSection.removeButton',
    'Remove…'
  )
  return (
    <SettingsGroup title={t('settings.project.dangerZone', 'Danger Zone')}>
      <SearchableSetting
        title={searchEntry.title}
        description={searchEntry.description}
        keywords={searchEntry.keywords}
        className="divide-y divide-border"
        forceVisible={forceVisible}
      >
        {selectedCheckout && onRequestRemoveCheckout ? (
          <div className="flex items-start justify-between gap-4 py-3">
            <div className="min-w-0 space-y-1">
              <p className="text-sm">{getRemoveProjectDescription('checkout', t)}</p>
              <p id={selectedCheckoutDescriptionId} className="text-xs text-muted-foreground">
                {selectedCheckoutHostLabel ? `${selectedCheckoutHostLabel} · ` : null}
                <span className="break-all font-mono">{selectedCheckout.path}</span>
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              aria-describedby={selectedCheckoutDescriptionId}
              onClick={() => onRequestRemoveCheckout(selectedCheckout)}
            >
              {removeLabel}
            </Button>
          </div>
        ) : null}
        <div className="space-y-2 py-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <p className="text-sm">{description}</p>
              <p className="text-xs text-muted-foreground">{filesNote}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={onRequestRemoveProject}
            >
              {removeLabel}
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
                  <RemovedCheckoutList groups={groups} onRemoveCheckout={onRequestRemoveCheckout} />
                </div>
              </CollapsibleContent>
            </Collapsible>
          ) : null}
        </div>
      </SearchableSetting>
    </SettingsGroup>
  )
}

export function RepositoryRemoveProjectSection({
  repo,
  setups,
  removalScope,
  activeCheckout,
  searchEntry,
  forceVisible,
  removeProject,
  removeCheckout,
  onClose
}: {
  repo: Repo
  setups: readonly ProjectHostSetup[]
  removalScope: SettingsProjectRemovalScope
  activeCheckout?: ProjectHostSetup | null
  searchEntry?: SettingsSearchEntry
  forceVisible: boolean
  removeProject: () => void
  removeCheckout?: (setup: ProjectHostSetup) => void
  onClose?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [dialogOpen, setDialogOpen] = useState(!searchEntry)
  const [pendingCheckoutRemoval, setPendingCheckoutRemoval] = useState<
    readonly [ProjectHostSetup] | null
  >(null)
  const closeDialog = () => {
    setDialogOpen(false)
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
  const canRemoveSingleCheckout =
    removalScope === 'project' && setups.length > 1 && Boolean(removeCheckout)
  const activeCheckoutKey = activeCheckout ? getSettingsSetupCheckoutKey(activeCheckout) : null
  const activeCheckoutIndex =
    canRemoveSingleCheckout && activeCheckoutKey
      ? setups.findIndex((setup) => getSettingsSetupCheckoutKey(setup) === activeCheckoutKey)
      : -1
  const selectedCheckout =
    activeCheckoutIndex >= 0 && setups[activeCheckoutIndex].repoId.trim().length > 0
      ? setups[activeCheckoutIndex]
      : null
  const selectedCheckoutHostLabel =
    activeCheckoutIndex >= 0 ? (hostLabels[activeCheckoutIndex] ?? '') : ''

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
    // Terminals opened elsewhere while confirming must be shown before they are closed.
    const currentTerminalCount = countSetupTerminalTabs(useAppStore.getState(), setups)
    if (currentTerminalCount > openTerminalCount) {
      setOpenTerminalCount(currentTerminalCount)
      return
    }
    closeDialog()
    removeProject()
  }

  return (
    <>
      {searchEntry ? (
        <RemoveProjectDangerZoneCard
          searchEntry={searchEntry}
          forceVisible={forceVisible}
          description={description}
          filesNote={filesNote}
          summary={summary}
          groups={groups}
          selectedCheckout={selectedCheckout}
          selectedCheckoutHostLabel={selectedCheckoutHostLabel}
          onRequestRemoveProject={() => {
            setOpenTerminalCount(countSetupTerminalTabs(useAppStore.getState(), setups))
            setDialogOpen(true)
          }}
          onRequestRemoveCheckout={
            canRemoveSingleCheckout ? (setup) => setPendingCheckoutRemoval([setup]) : undefined
          }
        />
      ) : null}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => (open ? setDialogOpen(true) : closeDialog())}
      >
        <DialogContent size="confirm" surface="security" scrollable>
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
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={closeDialog}>
              {t('auto.components.settings.RepositoryRemoveProjectSection.cancel', 'Cancel')}
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmRemove}>
              {t('auto.components.settings.RepositoryRemoveProjectSection.confirm', 'Remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {pendingCheckoutRemoval && removeCheckout ? (
        <RepositoryRemoveProjectSection
          key={getSettingsSetupCheckoutKey(pendingCheckoutRemoval[0])}
          repo={repo}
          setups={pendingCheckoutRemoval}
          removalScope="checkout"
          forceVisible
          removeProject={() => removeCheckout(pendingCheckoutRemoval[0])}
          onClose={() => setPendingCheckoutRemoval(null)}
        />
      ) : null}
    </>
  )
}
