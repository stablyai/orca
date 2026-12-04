import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../../shared/execution-host/execution-host-registry'
import { getSshConnectionHealth } from '../../../../../../shared/execution-host/execution-host-health'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { getExecutionHostHealthLabel } from '@/runtime/hosts/display/runtime-host-copy'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { SettingsGroup, SETTINGS_GROUP_ROW_BLEED_CLASS } from '../../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../../search/settings-search'
import { getSettingsSetupCheckoutKey } from '../../navigation/settings-project-list'
import {
  getSettingsCheckoutFolderName,
  getSettingsCheckoutHostId,
  getSettingsCheckoutsSearchEntry,
  groupSettingsCheckoutsByHost
} from '../../navigation/settings-checkout-list'
import { RepositoryRemoveProjectSection } from '../RepositoryRemoveProjectSection'
import { buildSetupHostOptions, getSetupStateLabel } from './repository-host-setup-options'
import { RepositoryHostSetupActions } from './RepositoryHostSetupActions'
import { selectRuntimeAwareSshStatus } from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  selectSettingsCheckoutHostLabel,
  SettingsCheckoutHostIcon
} from '../../navigation/SettingsProjectNavRow'

export function RepositoryCheckoutsSection({
  repo,
  setups,
  selectedSetup,
  selectionKey,
  removeCheckout,
  searchQuery
}: {
  repo: Repo
  setups: readonly ProjectHostSetup[]
  selectedSetup: ProjectHostSetup
  selectionKey: string
  removeCheckout: (setup: ProjectHostSetup) => Promise<void>
  searchQuery: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const setSettingsProjectHostSelection = useAppStore(
    (state) => state.setSettingsProjectHostSelection
  )
  const setupProjectExistingFolder = useAppStore((state) => state.setupProjectExistingFolder)
  const setupProjectClone = useAppStore((state) => state.setupProjectClone)
  const createProjectHostSetup = useAppStore((state) => state.createProjectHostSetup)
  const deleteProjectHostSetup = useAppStore((state) => state.deleteProjectHostSetup)
  const repos = useAppStore((state) => state.repos)
  const sshTargetLabels = useAppStore((state) => state.sshTargetLabels)
  const sshConnectionStates = useAppStore((state) => state.sshConnectionStates)
  const settings = useAppStore((state) => state.settings)
  const runtimeEnvironments = useAppStore((state) => state.runtimeEnvironments)
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const sshStateByEnvironment = useAppStore((state) => state.sshStateByEnvironment)
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  const hostOptions = useMemo(
    () =>
      buildExecutionHostRegistry({
        repos,
        settings,
        hostSource: 'configured-only',
        sshTargetLabels,
        sshConnectionStates,
        runtimeEnvironments,
        runtimeStatusByEnvironmentId,
        hostLabelOverrides
      }),
    [
      repos,
      settings,
      sshTargetLabels,
      sshConnectionStates,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      hostLabelOverrides
    ]
  )
  const projectHostSetupProjection = useAppStore((state) =>
    getProjectHostSetupProjectionFromState(state)
  )
  const projectHostSetups = useMemo(
    () => [
      ...setups,
      ...projectHostSetupProjection.setups.filter(
        (setup) =>
          setup.projectId === selectedSetup.projectId &&
          !setup.repoId.trim() &&
          !isFolderRepo(setup)
      )
    ],
    [setups, projectHostSetupProjection, selectedSetup.projectId]
  )
  const groups = useMemo(() => groupSettingsCheckoutsByHost(projectHostSetups), [projectHostSetups])
  const hostLabels = useAppStore(
    useShallow((state) => groups.map(([setup]) => selectSettingsCheckoutHostLabel(state, setup, t)))
  )
  const setupHostOptions = useMemo(
    () => buildSetupHostOptions({ projectHostSetups, hostOptions }, t),
    [projectHostSetups, hostOptions, t]
  )
  const hostOptionById = useMemo(
    () => new Map(hostOptions.map((option) => [option.id, option])),
    [hostOptions]
  )
  const [checkoutToRemoveKey, setCheckoutToRemoveKey] = useState<string | null>(null)
  const checkoutToRemove =
    checkoutToRemoveKey &&
    setups.find((setup) => getSettingsSetupCheckoutKey(setup) === checkoutToRemoveKey)
  const [removingSetupKey, setRemovingSetupKey] = useState<string | null>(null)
  const searchEntry = getSettingsCheckoutsSearchEntry(setups, t)
  if (!matchesSettingsSearch(searchQuery, [searchEntry, { title: repo.displayName }])) {
    return null
  }
  const selectedCheckoutKey = getSettingsSetupCheckoutKey(selectedSetup)
  return (
    <SettingsGroup title={searchEntry.title}>
      {groups.map(([first, ...rest], index) => {
        const hostId = getSettingsCheckoutHostId(first)
        const host = parseExecutionHostId(hostId)
        const owner = parseExecutionHostId(first.hostId)
        const environmentId =
          first.runtimeOwnerEnvironmentId ??
          (owner?.kind === 'runtime' ? owner.environmentId : null)
        const ownerState = environmentId
          ? runtimeHostConnectionStateForEntry(runtimeStatusByEnvironmentId.get(environmentId))
          : null
        const hostOption = hostOptionById.get(first.hostId)
        const nestedSshStatus =
          environmentId && host?.kind === 'ssh'
            ? selectRuntimeAwareSshStatus(
                { sshConnectionStates, sshStateByEnvironment },
                runtimeStatusByEnvironmentId,
                environmentId,
                host.targetId
              )
            : undefined
        const health = nestedSshStatus
          ? getSshConnectionHealth(nestedSshStatus)
          : hostOption?.health
        const problem =
          ownerState === 'workspace-window-closed'
            ? t(
                'auto.components.settings.RepositoryPane.hostStateWorkspaceWindowClosed',
                'Workspace window closed'
              )
            : ownerState === 'checking' || ownerState === 'reconnecting'
              ? t('runtime.health.connecting', 'Connecting')
              : ownerState === 'disconnected'
                ? t('auto.components.settings.RepositoryPane.hostStateDisconnected', 'Disconnected')
                : ownerState === 'runtime-unavailable' ||
                    nestedSshStatus === null ||
                    (!health && owner?.kind !== 'local')
                  ? t('auto.components.settings.RepositoryPane.hostStateUnknown', 'Unknown')
                  : health && health !== 'available' && health !== 'local'
                    ? getExecutionHostHealthLabel(
                        health,
                        hostOption?.blockedReason,
                        t,
                        hostOption?.vmState
                      )
                    : null
        return (
          <div key={getSettingsSetupCheckoutKey(first)} role="group" aria-label={hostLabels[index]}>
            <div
              data-settings-row=""
              className={cn(
                SETTINGS_GROUP_ROW_BLEED_CLASS,
                'flex items-center gap-2 bg-muted py-2 text-xs font-medium text-muted-foreground'
              )}
            >
              <SettingsCheckoutHostIcon setup={first} />
              <span className="min-w-0 flex-1 truncate" title={hostLabels[index]}>
                {hostLabels[index]}
              </span>
              {problem ? (
                <span className="flex shrink-0 items-center gap-1.5">
                  <span aria-hidden className="size-1.5 rounded-full bg-status-warning" />
                  {problem}
                </span>
              ) : null}
            </div>
            {[first, ...rest].map((setup) => {
              const checkoutKey = getSettingsSetupCheckoutKey(setup)
              const current = checkoutKey === selectedCheckoutKey
              const pending = !setup.repoId.trim()
              const folder = getSettingsCheckoutFolderName(setup)
              return (
                <div
                  key={checkoutKey}
                  data-settings-row=""
                  data-current={current ? 'true' : undefined}
                  className={cn(
                    SETTINGS_GROUP_ROW_BLEED_CLASS,
                    'flex min-w-0 items-center gap-2',
                    current && 'bg-accent text-accent-foreground'
                  )}
                >
                  {pending ? (
                    <div className="min-w-0 flex-1 truncate py-2.5 text-sm text-muted-foreground">
                      {getSetupStateLabel(setup.setupState, t)}
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-pressed={current}
                      className="min-w-0 flex-1 rounded-md py-2.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      title={setup.path}
                      onClick={() =>
                        setSettingsProjectHostSelection(selectionKey, setup.hostId, setup.id)
                      }
                    >
                      <span className="block truncate text-sm font-medium">{folder}</span>
                      <span className="block truncate font-mono text-xs text-muted-foreground">
                        {setup.path}
                      </span>
                    </button>
                  )}
                  {pending || setups.length > 1 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      disabled={removingSetupKey !== null}
                      aria-label={
                        pending
                          ? t('settings.projects.cancelHostSetup', 'Cancel host setup')
                          : t('settings.projects.removeCheckout', 'Remove checkout {{path}}', {
                              path: setup.path
                            })
                      }
                      onClick={async () => {
                        if (!pending) {
                          setCheckoutToRemoveKey(checkoutKey)
                          return
                        }
                        setRemovingSetupKey(checkoutKey)
                        await deleteProjectHostSetup({
                          setupId: setup.id,
                          hostId: setup.hostId
                        }).finally(() => setRemovingSetupKey(null))
                      }}
                    >
                      {pending
                        ? t('settings.projects.cancelHostSetup', 'Cancel host setup')
                        : t('auto.components.settings.RepositoryPane.removeSetup', 'Remove')}
                    </Button>
                  ) : null}
                </div>
              )
            })}
          </div>
        )
      })}
      <RepositoryHostSetupActions
        key={selectedCheckoutKey}
        repoDisplayName={repo.displayName}
        selectedProjectHostSetup={selectedSetup}
        setupHostOptions={setupHostOptions}
        setupProjectExistingFolder={setupProjectExistingFolder}
        setupProjectClone={setupProjectClone}
        createProjectHostSetup={createProjectHostSetup}
      />
      {checkoutToRemove && setups.length > 1 ? (
        <RepositoryRemoveProjectSection
          repo={repo}
          setups={[checkoutToRemove]}
          removalScope="checkout"
          forceVisible
          onClose={() => setCheckoutToRemoveKey(null)}
          removeProject={async () => {
            setRemovingSetupKey(getSettingsSetupCheckoutKey(checkoutToRemove))
            await removeCheckout(checkoutToRemove).finally(() => setRemovingSetupKey(null))
          }}
        />
      ) : null}
    </SettingsGroup>
  )
}
