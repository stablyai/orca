import { useState } from 'react'
import { useCloneFolderOverride } from '../../../sidebar/project-admission/clone-folder/use-clone-folder-override'
import { getProjectCloneCheckTarget } from '../../../../store/projects/project-host-routing'
import { Plus, X } from 'lucide-react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getProjectIdentityKey } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type {
  ProjectHostSetup,
  ProjectHostSetupResult
} from '../../../../../../shared/project/project-types'
import { useTranslate } from '@/i18n/use-translate'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { HostCombobox } from '../../../host-picker/HostCombobox'
import type { SetupHostOption } from './repository-host-setup-options'
import {
  HostSetupCloneStep,
  HostSetupExistingFolderStep,
  HostSetupPlannedStep,
  HostSetupStartActions
} from './repository-host-add-project-steps'

type RepositoryHostSetupActionsProps = {
  repoDisplayName: string
  selectedProjectHostSetup: ProjectHostSetup
  setupHostOptions: SetupHostOption[]
  selectionKey: string
}

type SetupStep = 'choose' | 'existing' | 'clone' | 'planned'

export function RepositoryHostSetupActions({
  repoDisplayName,
  selectedProjectHostSetup,
  setupHostOptions,
  selectionKey
}: RepositoryHostSetupActionsProps): React.JSX.Element | null {
  const t = useTranslate()
  const mounted = useMountedRef()
  const [isOpen, setIsOpen] = useState(false)
  const [step, setStep] = useState<SetupStep>('choose')
  const [selectedSetupHostId, setSelectedSetupHostId] = useState<ExecutionHostId | null>(null)
  const [setupPath, setSetupPath] = useState('')
  const [setupKind, setSetupKind] = useState<'git' | 'folder'>('git')
  const [cloneUrl, setCloneUrl] = useState('')
  const [cloneDestination, setCloneDestination] = useState('')
  const { cloneFolder, cloneArgs, setCloneFolderName, resetCloneFolder, checkCloneFolderTaken } =
    useCloneFolderOverride(cloneUrl, cloneDestination)
  const [isSettingUp, setIsSettingUp] = useState(false)
  const [isCloning, setIsCloning] = useState(false)
  const [isCreatingPendingSetup, setIsCreatingPendingSetup] = useState(false)
  const defaultSetupHostOption =
    setupHostOptions.find((option) => option.isAvailable && option.canUsePathActions) ??
    setupHostOptions.find((option) => option.isAvailable) ??
    setupHostOptions[0] ??
    null
  const setupTargetHostId = selectedSetupHostId ?? defaultSetupHostOption?.id ?? null
  const setupTargetHostOption =
    setupHostOptions.find((option) => option.id === setupTargetHostId) ?? null
  const canUseSetupTargetHost = setupTargetHostOption?.isAvailable ?? false
  const canUsePathActions =
    canUseSetupTargetHost && (setupTargetHostOption?.canUsePathActions ?? false)

  const resetFlow = (): void => {
    setIsOpen(false)
    setStep('choose')
    setSelectedSetupHostId(null)
    setSetupPath('')
    setCloneUrl('')
    setCloneDestination('')
    resetCloneFolder()
  }

  const selectAddedCheckout = (
    result: ProjectHostSetupResult,
    startingSelection: AppState['settingsProjectSetupSelection']
  ): void => {
    const state = useAppStore.getState()
    if (state.settingsProjectSetupSelection !== startingSelection) {
      return
    }
    const { id, repoId, hostId } = result.setup
    if (!isFolderRepo(result.repo) && getProjectIdentityKey(result.repo) === selectionKey) {
      state.setSettingsProjectHostSelection(selectionKey, hostId, id)
    } else if (mounted.current) {
      state.openSettingsTarget({ pane: 'repo', repoId, hostId })
    }
  }

  const handleExistingFolder = async (): Promise<void> => {
    if (!setupTargetHostId || !canUsePathActions || !setupPath.trim()) {
      return
    }
    setIsSettingUp(true)
    try {
      const { setupProjectExistingFolder, settingsProjectSetupSelection } = useAppStore.getState()
      const result = await setupProjectExistingFolder({
        projectId: selectedProjectHostSetup.projectId,
        hostId: setupTargetHostId,
        path: setupPath.trim(),
        kind: setupKind,
        displayName: repoDisplayName
      })
      if (result) {
        resetFlow()
        selectAddedCheckout(result, settingsProjectSetupSelection)
      }
    } finally {
      setIsSettingUp(false)
    }
  }

  const handleClone = async (): Promise<void> => {
    if (!setupTargetHostId || !canUsePathActions || !cloneUrl.trim() || !cloneDestination.trim()) {
      return
    }
    setIsCloning(true)
    try {
      const { setupProjectClone, settingsProjectSetupSelection } = useAppStore.getState()
      if (await checkCloneFolderTaken(getProjectCloneCheckTarget(setupTargetHostId))) {
        return
      }
      const result = await setupProjectClone({
        projectId: selectedProjectHostSetup.projectId,
        hostId: setupTargetHostId,
        ...cloneArgs,
        displayName: repoDisplayName
      })
      if (result) {
        resetFlow()
        selectAddedCheckout(result, settingsProjectSetupSelection)
      }
    } finally {
      setIsCloning(false)
    }
  }

  const handleCreatePendingSetup = async (): Promise<void> => {
    if (!setupTargetHostId || !canUseSetupTargetHost) {
      return
    }
    setIsCreatingPendingSetup(true)
    try {
      const result = await useAppStore.getState().createProjectHostSetup({
        projectId: selectedProjectHostSetup.projectId,
        hostId: setupTargetHostId,
        displayName: repoDisplayName,
        setupState: 'not-set-up',
        setupMethod: 'provisioned'
      })
      if (result) {
        resetFlow()
      }
    } finally {
      setIsCreatingPendingSetup(false)
    }
  }

  if (!isOpen) {
    return (
      <div data-settings-row="" className="py-1.5">
        <Button
          type="button"
          variant="ghost-inset"
          size="sm"
          className="w-full justify-start"
          disabled={setupHostOptions.length === 0}
          onClick={() => setIsOpen(true)}
        >
          <Plus className="size-4" />
          {t('settings.projects.addToAnotherHost', 'Add to another host…')}
        </Button>
      </div>
    )
  }

  return (
    <div data-settings-row="" className="space-y-3 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <Label className="text-sm font-semibold">
            {t('auto.components.settings.RepositoryPane.addProjectHost', 'Add project to host')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.RepositoryPane.addProjectHostHelp',
              'Choose where this project should also be available.'
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('auto.components.settings.RepositoryPane.closeHostSetup', 'Close')}
          onClick={resetFlow}
        >
          <X className="size-4" />
        </Button>
      </div>

      <div className="space-y-2">
        <Label className="text-xs font-medium text-muted-foreground">
          {t('auto.components.settings.RepositoryPane.setupHostLabel', 'Host')}
        </Label>
        <HostCombobox
          value={setupTargetHostId ?? ''}
          onChange={(value) => {
            const option = setupHostOptions.find((candidate) => candidate.id === value)
            if (option) {
              setSelectedSetupHostId(option.id)
            }
          }}
          options={setupHostOptions.map((option) => ({
            id: option.id,
            label: option.label,
            disabled: !option.isAvailable,
            detail: !option.isAvailable || !option.canUsePathActions ? option.detail : undefined
          }))}
          className="min-w-0"
        />
        {(!canUseSetupTargetHost || !canUsePathActions) && setupTargetHostOption ? (
          <p className="text-xs text-muted-foreground">{setupTargetHostOption.detail}</p>
        ) : null}
      </div>

      {step === 'choose' ? (
        <HostSetupStartActions
          pathActionsDisabled={!canUsePathActions}
          planDisabled={!canUseSetupTargetHost}
          onBrowse={() => setStep('existing')}
          onClone={() => setStep('clone')}
          onPlan={() => setStep('planned')}
        />
      ) : null}
      {step === 'existing' ? (
        <HostSetupExistingFolderStep
          setupPath={setupPath}
          setupKind={setupKind}
          disabled={!canUsePathActions}
          isSettingUp={isSettingUp}
          onBack={() => setStep('choose')}
          onPathChange={setSetupPath}
          onKindChange={setSetupKind}
          onSubmit={handleExistingFolder}
        />
      ) : null}
      {step === 'clone' ? (
        <HostSetupCloneStep
          cloneUrl={cloneUrl}
          cloneDestination={cloneDestination}
          disabled={!canUsePathActions}
          isCloning={isCloning}
          onBack={() => setStep('choose')}
          onCloneUrlChange={setCloneUrl}
          onCloneDestinationChange={setCloneDestination}
          cloneFolder={cloneFolder}
          onCloneFolderNameChange={setCloneFolderName}
          onSubmit={handleClone}
        />
      ) : null}
      {step === 'planned' ? (
        <HostSetupPlannedStep
          disabled={!canUseSetupTargetHost}
          isCreatingPendingSetup={isCreatingPendingSetup}
          hostLabel={setupTargetHostOption?.label ?? ''}
          onBack={() => setStep('choose')}
          onSubmit={handleCreatePendingSetup}
        />
      ) : null}
    </div>
  )
}
