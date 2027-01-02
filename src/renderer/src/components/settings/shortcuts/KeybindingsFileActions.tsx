import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { ChevronDown, Code2, ExternalLink, FileText, FolderOpen, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useEditConfigFileInOrca } from '../config-file/use-edit-config-file-in-orca'

function openFailureMessage(reason: string, t: Translate): string {
  switch (reason) {
    case 'not-absolute':
      return t(
        'auto.components.settings.ShortcutsPane.errors.notAbsolute',
        'Keybindings path is not absolute.'
      )
    case 'not-found':
      return t(
        'auto.components.settings.ShortcutsPane.errors.notFound',
        'Keybindings file was not found.'
      )
    case 'launch-failed':
      return t(
        'auto.components.settings.ShortcutsPane.errors.launchFailed',
        'Could not launch that editor.'
      )
    default:
      return t(
        'auto.components.settings.ShortcutsPane.errors.openFailed',
        'Could not open keybindings file.'
      )
  }
}

export function KeybindingsFileActions(): React.JSX.Element {
  const t = useTranslate()
  const keybindingSnapshot = useAppStoreKey('keybindingSnapshot')
  const ensureKeybindingsFile = appStoreActions.ensureKeybindingsFile
  const openKeybindingsFile = appStoreActions.openKeybindingsFile
  const revealKeybindingsFile = appStoreActions.revealKeybindingsFile
  const reloadKeybindings = appStoreActions.reloadKeybindings
  const editInOrca = useEditConfigFileInOrca()

  const prepareKeybindingsPath = async (): Promise<string | null> => {
    const snapshot = await ensureKeybindingsFile()
    return snapshot?.path ?? keybindingSnapshot?.path ?? null
  }

  const editKeybindingsInOrca = async (): Promise<void> => {
    try {
      await editInOrca('keybindings.json', async () => {
        const filePath = await prepareKeybindingsPath()
        if (!filePath) {
          toast.error(
            t(
              'auto.components.settings.KeybindingsFileActions.cdf794f46d',
              'Keybindings file is not available.'
            )
          )
        }
        return filePath
      })
    } catch (error) {
      toast.error(
        readIpcErrorDetail(error) ??
          t(
            'auto.components.settings.KeybindingsFileActions.dd532a01ce',
            'Failed to open keybindings in Orca.'
          )
      )
    }
  }

  const showKeybindingsFile = async (show: () => Promise<void>): Promise<void> => {
    try {
      await show()
    } catch {
      toast.error(openFailureMessage('open-failed', t))
    }
  }

  const openKeybindingsInExternalEditor = async (editorId: 'vscode' | 'cursor'): Promise<void> => {
    try {
      const filePath = await prepareKeybindingsPath()
      if (!filePath) {
        toast.error(
          t(
            'auto.components.settings.KeybindingsFileActions.cdf794f46d',
            'Keybindings file is not available.'
          )
        )
        return
      }
      const result = await window.api.shell.openInExternalEditor({
        path: filePath,
        builtInEditorId: editorId,
        ownerHostId: LOCAL_EXECUTION_HOST_ID
      })
      if (!result.ok) {
        toast.error(openFailureMessage(result.reason, t))
      }
    } catch (error) {
      toast.error(
        readIpcErrorDetail(error) ??
          t(
            'auto.components.settings.KeybindingsFileActions.c5886a31cc',
            'Failed to open external editor.'
          )
      )
    }
  }

  return (
    <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-border bg-background shadow-xs">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="rounded-none border-0 shadow-none"
        onClick={() => void editKeybindingsInOrca()}
      >
        <FileText className="size-3" />
        {t('auto.components.settings.KeybindingsFileActions.ad58206841', 'Edit file in Orca')}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="rounded-none border-l border-border"
            aria-label={t(
              'auto.components.settings.KeybindingsFileActions.400397a10d',
              'Open keybindings file menu'
            )}
          >
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {keybindingSnapshot?.path ? (
            <DropdownMenuLabel className="max-w-xs wrap-anywhere">
              <code>{keybindingSnapshot.path}</code>
            </DropdownMenuLabel>
          ) : null}
          <DropdownMenuItem onSelect={() => void showKeybindingsFile(openKeybindingsFile)}>
            <ExternalLink className="size-3.5" />
            {t(
              'auto.components.settings.KeybindingsFileActions.4bfe7a2e43',
              'Open with default app'
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void openKeybindingsInExternalEditor('vscode')}>
            <Code2 className="size-3.5" />
            {t('auto.components.settings.KeybindingsFileActions.1637f64033', 'Open in VS Code')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void openKeybindingsInExternalEditor('cursor')}>
            <Code2 className="size-3.5" />
            {t('auto.components.settings.KeybindingsFileActions.9e24c0e858', 'Open in Cursor')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void showKeybindingsFile(revealKeybindingsFile)}>
            <FolderOpen className="size-3.5" />
            {t(
              'auto.components.settings.KeybindingsFileActions.c322555264',
              'Reveal in file manager'
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void reloadKeybindings()}>
            <RefreshCw className="size-3.5" />
            {t('auto.components.settings.KeybindingsFileActions.5b639aea5c', 'Reload from disk')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
