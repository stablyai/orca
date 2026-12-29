import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useState, type ComponentType, type ReactNode } from 'react'
import { FolderOpen, Globe, Lightbulb, Loader2, Server } from 'lucide-react'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RemoteFileBrowser } from '../../host-path-browser/RemoteFileBrowser'
import { useTranslate } from '@/i18n/use-translate'

type AddRepoServerPathStartStepProps = {
  serverPath: string
  runtimeEnvironmentId: string | null | undefined
  isAddingServerPath: boolean
  addProjectBusyLabel: string | null
  hostSelector?: ReactNode
  notice?: ReactNode
  initialBrowsing?: boolean
  directEntry?: boolean
  onServerPathChange: (path: string) => void
  onAddServerPath: (kind: 'git' | 'folder') => void
  onOpenCloneStep: () => void
  onOpenCreateStep: () => void
}

export function AddRepoServerPathStartStep({
  serverPath,
  runtimeEnvironmentId,
  isAddingServerPath,
  addProjectBusyLabel,
  hostSelector,
  notice,
  initialBrowsing = false,
  directEntry = false,
  onServerPathChange,
  onAddServerPath,
  onOpenCloneStep,
  onOpenCreateStep
}: AddRepoServerPathStartStepProps): React.JSX.Element {
  const t = useTranslate()
  const [browsing, setBrowsing] = useState(initialBrowsing)
  // Windows picks/Explorer drops arrive prefilled; expose their path immediately.
  const [pathEntryOpen, setPathEntryOpen] = useState(initialBrowsing || serverPath.trim() !== '')

  const [attempted, setAttempted] = useSubmitAttempt(pathEntryOpen)
  const pathError = useFieldError(attempted && !serverPath.trim())
  // A host that dropped out leaves no owner; the path would be added to this computer.
  const addDisabled = isAddingServerPath || !runtimeEnvironmentId
  const add = (kind: 'git' | 'folder'): void => {
    setAttempted(true)
    if (serverPath.trim() && !addDisabled) {
      onAddServerPath(kind)
    }
  }
  if (browsing && runtimeEnvironmentId) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.sidebar.AddRepoServerStartStep.ac66a3ed2d',
              'Browse host filesystem'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.AddRepoServerStartStep.0f8aba944c',
              'Navigate to a directory and click Select to choose it.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RemoteFileBrowser
          runtimeEnvironmentId={runtimeEnvironmentId}
          initialPath={serverPath || '~'}
          onSelect={(path) => {
            onServerPathChange(path)
            setBrowsing(false)
            setPathEntryOpen(true)
          }}
          onCancel={() => setBrowsing(false)}
        />
      </>
    )
  }

  if (!pathEntryOpen) {
    const disabled = isAddingServerPath || !runtimeEnvironmentId

    return (
      <>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sidebar.AddRepoServerStartStep.39bd249b3a', 'Add a project')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.AddRepoServerStartStep.8efa930eb5',
              'Add another project from the selected host.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 pt-2">
          {hostSelector}
          {notice}
          <div className="grid grid-cols-3 gap-2">
            <AddRepoServerStartAction
              icon={FolderOpen}
              title={t('auto.components.sidebar.AddRepoServerStartStep.0adf083af7', 'Browse host')}
              description={t(
                'auto.components.sidebar.AddRepoServerStartStep.516187414c',
                'Existing project or folder'
              )}
              disabled={disabled}
              onClick={() => setBrowsing(true)}
            />
            <AddRepoServerStartAction
              icon={Globe}
              title={t(
                'auto.components.sidebar.AddRepoServerStartStep.47759c9491',
                'Clone from URL'
              )}
              description={t(
                'auto.components.sidebar.AddRepoServerStartStep.a2ea37d549',
                'Remote Git repository'
              )}
              disabled={disabled}
              onClick={onOpenCloneStep}
            />
            <AddRepoServerStartAction
              icon={Server}
              title={t(
                'auto.components.sidebar.AddRepoServerStartStep.a81ffa0a99',
                'Create on host'
              )}
              description={t(
                'auto.components.sidebar.AddRepoServerStartStep.d40d751517',
                'New repo or folder'
              )}
              disabled={disabled}
              onClick={onOpenCreateStep}
            />
          </div>

          <div className="flex items-center gap-3 rounded-md border border-border bg-muted px-3 py-2.5 text-xs text-muted-foreground">
            <span className="grid size-7 shrink-0 place-items-center rounded-md bg-background text-foreground">
              <Lightbulb className="size-3.5" />
            </span>
            <span className="min-w-0">
              {t(
                'auto.components.sidebar.AddRepoServerStartStep.6b9958492a',
                'Want to import many repos at once? Browse to the parent folder.'
              )}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setPathEntryOpen(true)}
            disabled={disabled}
            className="mx-auto block rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-40"
          >
            {t('auto.components.sidebar.AddRepoServerStartStep.438493f214', 'Enter host path')}
          </button>
        </div>
      </>
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t('auto.components.sidebar.AddRepoServerStartStep.3d0c035483', 'Open host project')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.sidebar.AddRepoServerStartStep.423b5d3d31',
            'Add a Git repository or folder that already exists on the selected host.'
          )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3 pt-2">
        {hostSelector}
        {notice}
        <div className="space-y-1">
          <label
            htmlFor="server-project-path"
            className="block text-[11px] font-medium text-muted-foreground"
          >
            {t('auto.components.sidebar.AddRepoServerStartStep.867692f505', 'Host path')}
          </label>
          <div className="flex gap-2">
            <Input
              id="server-project-path"
              {...pathError.props}
              value={serverPath}
              onChange={(event) => onServerPathChange(event.target.value)}
              placeholder={t(
                'auto.components.sidebar.AddRepoServerStartStep.92d25420a0',
                '/home/user/project'
              )}
              className="h-11 min-w-0 flex-1 font-mono text-sm"
              disabled={isAddingServerPath}
              autoFocus
              spellCheck={false}
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-11 w-11 shrink-0"
                  onClick={() => setBrowsing(true)}
                  disabled={isAddingServerPath || !runtimeEnvironmentId}
                  aria-label={t(
                    'auto.components.sidebar.AddRepoServerStartStep.ac66a3ed2d',
                    'Browse host filesystem'
                  )}
                >
                  <FolderOpen className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t(
                  'auto.components.sidebar.AddRepoServerStartStep.ac66a3ed2d',
                  'Browse host filesystem'
                )}
              </TooltipContent>
            </Tooltip>
          </div>
          {pathError.hint}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={() => add('git')} disabled={addDisabled} className="h-10">
            {t('auto.components.sidebar.AddRepoServerStartStep.8da4d1a5be', 'Add Git Project')}
          </Button>
          <Button
            onClick={() => add('folder')}
            disabled={addDisabled}
            variant="outline"
            className="h-10"
          >
            {t('auto.components.sidebar.AddRepoServerStartStep.e1710bf831', 'Open as Folder')}
          </Button>
        </div>
        {isAddingServerPath && addProjectBusyLabel ? (
          <div className="flex items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin" />
            <span>{addProjectBusyLabel}</span>
          </div>
        ) : null}
        {!directEntry ? (
          <button
            type="button"
            onClick={() => setPathEntryOpen(false)}
            disabled={isAddingServerPath}
            className="mx-auto block rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-40"
          >
            {t('auto.components.sidebar.AddRepoServerStartStep.ae990c86a0', 'Back to add options')}
          </button>
        ) : null}
      </div>
    </>
  )
}

type AddRepoServerStartActionProps = {
  icon: ComponentType<{ className?: string }>
  title: string
  description: string
  disabled: boolean
  onClick: () => void
}

function AddRepoServerStartAction({
  icon: Icon,
  title,
  description,
  disabled,
  onClick
}: AddRepoServerStartActionProps): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      disabled={disabled}
      onClick={onClick}
      className="h-32 min-w-0 flex-col gap-3 whitespace-normal border-border/80 bg-background px-3 py-4 text-center"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground">
        <Icon className="size-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold leading-5 text-foreground">{title}</span>
        <span className="mt-0.5 block text-[11px] font-normal leading-4 text-muted-foreground">
          {description}
        </span>
      </span>
    </Button>
  )
}
