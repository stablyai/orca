import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { ArrowLeft, FolderOpen, LoaderCircle } from 'lucide-react'
import { CloneFolderNameField } from '../../sidebar/project-admission/clone-folder/CloneFolderNameField'
import type { CloneFolderOverride } from '../../sidebar/project-admission/clone-folder/use-clone-folder-override'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { RepoKind } from '../../../../../shared/repository/repo-types'

export function ExistingFolderForm({
  setupPath,
  setupKind,
  isSubmitting,
  onBack,
  onPathChange,
  onKindChange,
  onBrowse,
  onSubmit
}: {
  setupPath: string
  setupKind: RepoKind
  isSubmitting: boolean
  onBack: () => void
  onPathChange: (value: string) => void
  onKindChange?: (value: RepoKind) => void
  onBrowse: () => void
  onSubmit: () => void
}): React.JSX.Element {
  const [attempted, setAttempted] = useSubmitAttempt()
  const pathError = useFieldError(attempted && !setupPath.trim())
  const submit = (): void => {
    setAttempted(true)
    if (!isSubmitting && setupPath.trim()) {
      onSubmit()
    }
  }
  const t = useTranslate()
  return (
    <div className="space-y-3">
      <StepBackButton
        onBack={onBack}
        label={t('auto.components.settings.RepositoryPane.existingFolder', 'Existing folder')}
      />
      <div className="flex gap-2">
        <Input
          {...pathError.props}
          value={setupPath}
          onChange={(event) => onPathChange(event.target.value)}
          aria-label={t(
            'auto.components.sidebar.SidebarWorkspaceOptionsMenu.folderPathOnly',
            'Folder path'
          )}
          placeholder={t(
            'auto.components.settings.RepositoryPane.setupExistingFolderPathPlaceholder',
            '/path/to/project/on/host'
          )}
          className="h-9 min-w-0 flex-1 font-mono text-sm"
          spellCheck={false}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-9 shrink-0"
          onClick={onBrowse}
          aria-label={t(
            'auto.components.sidebar.CreateProjectLocationField.f520f83a97',
            'Browse host filesystem'
          )}
        >
          <FolderOpen className="size-4" />
        </Button>
      </div>
      {pathError.hint}
      {onKindChange ? (
        <Select value={setupKind} onValueChange={(value) => onKindChange(value as RepoKind)}>
          <SelectTrigger
            density="compact"
            className="h-9"
            aria-label={t(
              'auto.components.new.workspace.SetProjectLocationDialog.projectType',
              'Project type'
            )}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="git">
              {t('auto.components.settings.RepositoryPane.setupKindGit', 'Git repo')}
            </SelectItem>
            <SelectItem value="folder">
              {t('auto.components.settings.RepositoryPane.setupKindFolder', 'Folder')}
            </SelectItem>
          </SelectContent>
        </Select>
      ) : null}
      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={isSubmitting} onClick={submit}>
          {isSubmitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
          {isSubmitting
            ? t('auto.components.settings.RepositoryPane.settingUpHost', 'Importing...')
            : t(
                'auto.components.new.workspace.SetProjectLocationDialog.saveLocation',
                'Set location'
              )}
        </Button>
      </div>
    </div>
  )
}

export function CloneForm({
  cloneUrl,
  cloneDestination,
  isSubmitting,
  onBack,
  onCloneUrlChange,
  onCloneDestinationChange,
  cloneFolder,
  onCloneFolderNameChange,
  onBrowse,
  onSubmit
}: {
  cloneUrl: string
  cloneDestination: string
  isSubmitting: boolean
  onBack: () => void
  onCloneUrlChange: (value: string) => void
  onCloneDestinationChange: (value: string) => void
  cloneFolder: CloneFolderOverride | null
  onCloneFolderNameChange: (name: string) => void
  onBrowse: () => void
  onSubmit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [attempted, setAttempted] = useSubmitAttempt()
  const urlError = useFieldError(attempted && !cloneUrl.trim())
  const destError = useFieldError(attempted && !cloneDestination.trim())
  const submit = (): void => {
    setAttempted(true)
    if (
      !isSubmitting &&
      cloneUrl.trim() &&
      cloneDestination.trim() &&
      cloneFolder?.name.trim() !== ''
    ) {
      onSubmit()
    }
  }
  const cloneUrlLabel = t(
    'auto.components.settings.RepositoryPane.cloneUrlPlaceholder',
    'Repository URL'
  )
  return (
    <div className="space-y-3">
      <StepBackButton
        onBack={onBack}
        label={t('auto.components.settings.RepositoryPane.cloneFromUrl', 'Clone from URL')}
      />
      <Input
        {...urlError.props}
        value={cloneUrl}
        onChange={(event) => onCloneUrlChange(event.target.value)}
        aria-label={cloneUrlLabel}
        placeholder={cloneUrlLabel}
        className="h-9 min-w-0"
        spellCheck={false}
      />
      {urlError.hint}
      <div className="flex gap-2">
        <Input
          {...destError.props}
          value={cloneDestination}
          onChange={(event) => onCloneDestinationChange(event.target.value)}
          aria-label={t('auto.components.sidebar.AddRepoSteps.cloneParentFolder', 'Parent folder')}
          placeholder={t(
            'auto.components.settings.RepositoryPane.cloneDestinationPlaceholder',
            '/destination/on/host'
          )}
          className="h-9 min-w-0 flex-1 font-mono text-sm"
          spellCheck={false}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-9 shrink-0"
          onClick={onBrowse}
          aria-label={t(
            'auto.components.sidebar.CreateProjectLocationField.f520f83a97',
            'Browse host filesystem'
          )}
        >
          <FolderOpen className="size-4" />
        </Button>
      </div>
      {destError.hint}
      {cloneFolder ? (
        <CloneFolderNameField
          attempted={attempted}
          cloneFolder={cloneFolder}
          disabled={isSubmitting}
          onChange={onCloneFolderNameChange}
        />
      ) : null}
      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={isSubmitting} onClick={submit}>
          {isSubmitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
          {isSubmitting
            ? t('auto.components.settings.RepositoryPane.cloningHost', 'Cloning...')
            : t('auto.components.settings.RepositoryPane.cloneHost', 'Clone')}
        </Button>
      </div>
    </div>
  )
}

export function LocationActionButton({
  icon: Icon,
  title,
  description,
  onClick
}: {
  icon: typeof FolderOpen
  title: string
  description: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex min-h-[3.25rem] w-full items-center gap-3 rounded-md border border-border/70 bg-muted/20 px-3 py-2.5 text-left transition-colors',
        'hover:bg-accent focus-visible:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none'
      )}
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-5">{title}</span>
        <span className="mt-0.5 block text-xs font-normal leading-4 text-muted-foreground">
          {description}
        </span>
      </span>
    </button>
  )
}

function StepBackButton({
  onBack,
  label
}: {
  onBack: () => void
  label: string
}): React.JSX.Element {
  return (
    <Button type="button" variant="ghost" size="sm" className="-ml-2 gap-2" onClick={onBack}>
      <ArrowLeft className="size-4" />
      {label}
    </Button>
  )
}
