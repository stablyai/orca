import { useFieldError } from '@/components/ui/field-error'
import { useId } from 'react'
import { Folder, FolderOpen, Pencil } from 'lucide-react'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RemoteFileBrowser } from '../../host-path-browser/RemoteFileBrowser'
import { useTranslate } from '@/i18n/use-translate'

type CreateProjectParentBrowserProps = {
  runtimeEnvironmentId?: string | null
  sshTargetId?: string | null
  createParent: string
  onParentChange: (value: string) => void
  onClose: () => void
}

export function CreateProjectParentBrowser({
  runtimeEnvironmentId,
  sshTargetId,
  createParent,
  onParentChange,
  onClose
}: CreateProjectParentBrowserProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t(
            'auto.components.sidebar.CreateProjectLocationField.f520f83a97',
            'Browse host filesystem'
          )}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.sidebar.CreateProjectLocationField.b589b77997',
            'Navigate to a directory and click Select to choose it.'
          )}
        </DialogDescription>
      </DialogHeader>
      {sshTargetId ? (
        <RemoteFileBrowser
          targetId={sshTargetId}
          initialPath={createParent || '~'}
          onSelect={(path) => {
            onParentChange(path)
            onClose()
          }}
          onCancel={onClose}
        />
      ) : (
        <RemoteFileBrowser
          runtimeEnvironmentId={runtimeEnvironmentId as string}
          initialPath={createParent || '~'}
          onSelect={(path) => {
            onParentChange(path)
            onClose()
          }}
          onCancel={onClose}
        />
      )}
    </>
  )
}

type CreateProjectLocationFieldProps = {
  createParent: string
  isCreating: boolean
  attempted: boolean
  manualParentEntry: boolean
  runtimeEnvironmentId?: string | null
  onParentChange: (value: string) => void
  onPickParent: () => void
  onBrowseServer: () => void
}

export function CreateProjectLocationField({
  createParent,
  isCreating,
  attempted,
  manualParentEntry,
  runtimeEnvironmentId,
  onParentChange,
  onPickParent,
  onBrowseServer
}: CreateProjectLocationFieldProps): React.JSX.Element {
  const t = useTranslate()
  const error = useFieldError(attempted && !createParent.trim())
  const locationLabelId = useId()
  return (
    <div className="space-y-1">
      <span id={locationLabelId} className="text-[11px] font-medium text-muted-foreground block">
        {t('auto.components.sidebar.CreateProjectLocationField.134e37f711', 'Location')}
      </span>

      {manualParentEntry ? (
        <div className="flex gap-2">
          <Input
            {...error.props}
            aria-labelledby={locationLabelId}
            value={createParent}
            onChange={(e) => onParentChange(e.target.value)}
            placeholder={t(
              'auto.components.sidebar.CreateProjectLocationField.2a20a603a3',
              '/home/user/projects'
            )}
            className="h-11 min-w-0 flex-1 text-sm font-mono"
            disabled={isCreating}
            spellCheck={false}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-11 w-11 shrink-0"
                onClick={onBrowseServer}
                disabled={isCreating || !runtimeEnvironmentId}
                aria-label={t(
                  'auto.components.sidebar.CreateProjectLocationField.f520f83a97',
                  'Browse host filesystem'
                )}
              >
                <FolderOpen className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t(
                'auto.components.sidebar.CreateProjectLocationField.f520f83a97',
                'Browse host filesystem'
              )}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : createParent ? (
        <div className="group flex items-center gap-2.5 rounded-md border border-border bg-background/40 h-11 min-w-0 px-3 text-sm">
          <span className="flex-1 min-w-0 truncate font-mono text-[12px]" title={createParent}>
            {createParent}
          </span>
          <button
            type="button"
            onClick={onPickParent}
            disabled={isCreating}
            className="shrink-0 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:cursor-not-allowed"
            aria-label={t(
              'auto.components.sidebar.CreateProjectLocationField.afaf54f245',
              'Change parent folder'
            )}
          >
            <Pencil className="size-3" />
            {t('auto.components.sidebar.CreateProjectLocationField.632b456b1b', 'Change')}
          </button>
        </div>
      ) : (
        <Button
          {...error.props}
          type="button"
          variant="outline"
          onClick={onPickParent}
          disabled={isCreating}
          className="w-full h-11 justify-start text-sm text-muted-foreground font-normal gap-2.5"
        >
          <span className="shrink-0 inline-flex items-center justify-center size-7 rounded-md border border-border/70 bg-background/40">
            <Folder className="size-3.5" />
          </span>
          {t(
            'auto.components.sidebar.CreateProjectLocationField.95548e33bf',
            'Choose parent folder...'
          )}
        </Button>
      )}
      {error.hint}
    </div>
  )
}
