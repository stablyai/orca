// @protected-copy
import { useEffect, useState } from 'react'
import {
  ChevronDown,
  Eraser,
  FastForward,
  FolderOpen,
  Loader2,
  Plus,
  RotateCcw,
  Square
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  PythonEnvironment,
  PythonEnvironmentLookup
} from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { IpynbToolbarButton } from '../cells/IpynbCellToolbar'
import { IpynbKernelSetupDialog } from './IpynbKernelSetupDialog'
import {
  offerVirtualEnvironment,
  interruptKernel,
  restartKernel,
  selectEnvironment
} from './ipynb-kernel-session'
import { useNotebookKernelState } from './ipynb-kernel-store'

type KernelState = ReturnType<typeof useNotebookKernelState>

function environmentLabel({ name, version }: PythonEnvironment): string {
  return version ? `${name} (Python ${version})` : name
}

function kernelLabel(
  { environment, status, setup }: KernelState,
  t: Translate = translate
): string {
  if (setup?.phase === 'installing') {
    return t('auto.components.editor.IpynbViewer.kernelInstalling', 'Installing ipykernel…')
  }
  if (setup?.phase === 'creating-venv') {
    return t('auto.components.editor.IpynbViewer.kernelCreatingVenv', 'Creating .venv…')
  }
  if (status === 'starting') {
    return t('auto.components.editor.IpynbViewer.kernelStarting', 'Starting…')
  }
  if (status === 'dead') {
    return t('auto.components.editor.IpynbViewer.kernelDead', 'Kernel died')
  }
  return environment
    ? environmentLabel(environment)
    : t('auto.components.editor.IpynbViewer.selectKernel', 'Select Kernel')
}

function EnvironmentItems({ environments }: { environments: PythonEnvironment[] }) {
  return environments.map((environment) => (
    <DropdownMenuRadioItem key={environment.path} value={environment.path}>
      <span className="flex min-w-0 flex-col">
        <span>{environmentLabel(environment)}</span>
        <span className="truncate text-xs text-muted-foreground">{environment.path}</span>
      </span>
    </DropdownMenuRadioItem>
  ))
}

async function browseForPython(filePath: string): Promise<void> {
  const path = await window.api.shell.pickAttachment()
  if (!path) {
    return
  }
  const environment = await window.api.notebook.describePython({ path })
  if (environment) {
    selectEnvironment(filePath, environment)
  } else {
    toast.error(
      translate(
        'auto.components.editor.IpynbViewer.notPython',
        'That file is not a Python interpreter.'
      )
    )
  }
}

export function IpynbKernelToolbar({
  filePath,
  rootPath,
  onRunAll,
  onClearAll
}: {
  filePath: string
  rootPath: string | null
  onRunAll: () => void
  onClearAll: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const kernel = useNotebookKernelState(filePath)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [lookupAttempt, setLookupAttempt] = useState(0)
  const [lookup, setLookup] = useState<{
    key: string
    result: PythonEnvironmentLookup | { status: 'failed' }
  } | null>(null)
  const lookupKey = JSON.stringify([filePath, rootPath, kernel.trusted, lookupAttempt])
  const result = lookup?.key === lookupKey ? lookup.result : null
  const lookupError = result && 'status' in result ? result.status : null
  const environments = result && !('status' in result) ? result : null
  const retryLookup = (): void => setLookupAttempt((attempt) => attempt + 1)
  const changePickerOpen = (open: boolean): void => {
    if (open) {
      retryLookup()
    }
    setPickerOpen(open)
  }
  const settling =
    kernel.status === 'starting' || (kernel.setup !== null && kernel.setup.phase !== 'idle')
  // A PATH interpreter, not the selected one: that may be the very .venv being (re)created.
  const venvBase = environments?.path[0]
  const untrustedHint = t(
    'auto.components.editor.IpynbViewer.trustFirst',
    'Run a cell to trust this notebook first'
  )

  useEffect(() => {
    if (!pickerOpen) {
      return
    }
    let current = true
    void window.api.notebook
      .listPythonEnvironments({ filePath, rootPath, runWorkspaceInterpreters: kernel.trusted })
      .then(
        (found) => {
          if (current) {
            setLookup({ key: lookupKey, result: found })
          }
        },
        () => {
          if (current) {
            setLookup({ key: lookupKey, result: { status: 'failed' } })
          }
        }
      )
    return () => {
      current = false
    }
  }, [filePath, kernel.trusted, lookupKey, pickerOpen, rootPath])

  const choose = (path: string): void => {
    const environment = [...(environments?.workspace ?? []), ...(environments?.path ?? [])].find(
      (candidate) => candidate.path === path
    )
    if (environment) {
      selectEnvironment(filePath, environment)
    }
  }

  return (
    <div className="flex items-center gap-1">
      {kernel.busy ? (
        <IpynbToolbarButton
          label={t('auto.components.editor.IpynbViewer.interrupt', 'Interrupt')}
          onClick={() => interruptKernel(filePath)}
        >
          <Square />
        </IpynbToolbarButton>
      ) : null}
      <IpynbToolbarButton
        label={t('auto.components.editor.IpynbViewer.restart', 'Restart kernel')}
        // No kernel can start before trust, so a restart there would silently do nothing.
        disabled={!kernel.environment || !kernel.trusted || settling}
        disabledReason={kernel.environment && !kernel.trusted ? untrustedHint : undefined}
        onClick={() => restartKernel(filePath)}
      >
        <RotateCcw />
      </IpynbToolbarButton>
      <IpynbToolbarButton
        label={t('auto.components.editor.IpynbViewer.runAll', 'Run all')}
        onClick={onRunAll}
      >
        <FastForward />
      </IpynbToolbarButton>
      <IpynbToolbarButton
        label={t('auto.components.editor.IpynbViewer.clearAll', 'Clear all outputs')}
        onClick={onClearAll}
      >
        <Eraser />
      </IpynbToolbarButton>
      {kernel.interruptStalled ? (
        <Button type="button" variant="link" size="xs" onClick={() => restartKernel(filePath)}>
          {t('auto.components.editor.IpynbViewer.notResponding', 'Not responding. Restart kernel')}
        </Button>
      ) : null}
      <DropdownMenu open={pickerOpen} onOpenChange={changePickerOpen}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="xs" disabled={settling}>
            {settling ? (
              <Loader2 className="size-3 animate-spin" />
            ) : kernel.status === 'ready' ? (
              <span
                className={cn(
                  'size-2 rounded-full',
                  kernel.busy
                    ? 'animate-pulse bg-muted-foreground motion-reduce:animate-none'
                    : 'bg-status-success'
                )}
              />
            ) : null}
            <span className={cn(kernel.status === 'dead' && 'text-destructive')}>
              {kernelLabel(kernel, t)}
            </span>
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-md">
          {lookupError ? (
            <>
              <DropdownMenuLabel role="status">
                {lookupError === 'missing-notebook'
                  ? t(
                      'auto.components.editor.IpynbViewer.notebookMissing',
                      'The notebook file is missing.'
                    )
                  : t(
                      'auto.components.editor.IpynbViewer.environmentLookupFailed',
                      'Could not load Python environments.'
                    )}
              </DropdownMenuLabel>
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault()
                  retryLookup()
                }}
              >
                {t('auto.components.editor.IpynbViewer.retryEnvironmentLookup', 'Retry')}
              </DropdownMenuItem>
            </>
          ) : environments === null ? (
            <DropdownMenuItem disabled>
              <Loader2 className="animate-spin" />
              {t(
                'auto.components.editor.IpynbViewer.findingPython',
                'Finding Python environments…'
              )}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuRadioGroup value={kernel.environment?.path ?? ''} onValueChange={choose}>
              {environments.workspace.length > 0 ? (
                <DropdownMenuLabel>
                  {t('auto.components.editor.IpynbViewer.recommended', 'Recommended')}
                </DropdownMenuLabel>
              ) : null}
              <EnvironmentItems environments={environments.workspace} />
              {environments.path.length > 0 ? (
                <DropdownMenuLabel>
                  {t('auto.components.editor.IpynbViewer.pythonOnPath', 'Python on PATH')}
                </DropdownMenuLabel>
              ) : null}
              <EnvironmentItems environments={environments.path} />
            </DropdownMenuRadioGroup>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void browseForPython(filePath)}>
            <FolderOpen />
            {t('auto.components.editor.IpynbViewer.browsePython', 'Browse for Python…')}
          </DropdownMenuItem>
          {/* Why trusted: it reuses an existing .venv, running a Python the repo may have shipped. */}
          <DropdownMenuItem
            disabled={!venvBase || !kernel.trusted}
            onSelect={() => {
              if (venvBase) {
                offerVirtualEnvironment(filePath, venvBase)
              }
            }}
          >
            <Plus />
            <span className="flex min-w-0 flex-col">
              <span>
                {t(
                  'auto.components.editor.IpynbViewer.createVenvItem',
                  'Create virtual environment…'
                )}
              </span>
              {venvBase && !kernel.trusted ? (
                <span className="text-xs text-muted-foreground">{untrustedHint}</span>
              ) : null}
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <IpynbKernelSetupDialog
        filePath={filePath}
        rootPath={rootPath}
        setup={kernel.setup}
        // The picker stands in for the dialog; closing it without a pick brings the dialog back.
        open={!pickerOpen}
        onChooseAnother={() => changePickerOpen(true)}
      />
    </div>
  )
}
