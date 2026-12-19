import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import React from 'react'
import { ChevronDown, Code2, ExternalLink, FileText, FolderOpen, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { revealFloatingWorkspacePanel } from '../../floating-terminal/workspace/floating-workspace-panel-reveal'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { floatingWorkspaceUnavailableReason } from '@/components/floating-terminal/workspace/floating-workspace-availability'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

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
  const openFiles = useAppStoreKey('openFiles')
  const openFile = appStoreActions.openFile
  const closeFile = appStoreActions.closeFile
  const updateSettings = appStoreActions.updateSettings
  const floatingTerminalEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.floatingTerminalEnabled === true
  )
  const floatingTerminalToggleFrameRef = React.useRef<number | null>(null)

  const cancelFloatingTerminalToggleFrame = React.useCallback((): void => {
    if (floatingTerminalToggleFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(floatingTerminalToggleFrameRef.current)
    floatingTerminalToggleFrameRef.current = null
  }, [])

  const setActionsRootNode = React.useCallback(
    (node: HTMLDivElement | null): void => {
      // Cancel this control’s deferred floating-terminal toggle on detach.
      if (!node) {
        cancelFloatingTerminalToggleFrame()
      }
    },
    [cancelFloatingTerminalToggleFrame]
  )

  const prepareKeybindingsPath = async (): Promise<string | null> => {
    const snapshot = await ensureKeybindingsFile()
    return snapshot?.path ?? keybindingSnapshot?.path ?? null
  }

  const editKeybindingsInOrca = async (): Promise<void> => {
    // The editor opens in the floating workspace, which a browser tab cannot host.
    const unavailable = floatingWorkspaceUnavailableReason()
    if (unavailable) {
      toast.info(unavailable)
      return
    }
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
      const existingFile = openFiles.find(
        (file) => file.filePath === filePath && file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      )
      if (existingFile && !existingFile.isDirty) {
        // Reopen clean error tabs so a prior failed read can retry.
        closeFile(existingFile.id)
      }
      openFile(
        {
          filePath,
          relativePath: 'keybindings.json',
          worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
          language: detectLanguage('keybindings.json'),
          mode: 'edit',
          runtimeEnvironmentId: null
        },
        { preview: false, suppressActiveRuntimeFallback: true }
      )
      if (!floatingTerminalEnabled) {
        await updateSettings({ floatingTerminalEnabled: true })
      }
      cancelFloatingTerminalToggleFrame()
      floatingTerminalToggleFrameRef.current = requestAnimationFrame(() => {
        floatingTerminalToggleFrameRef.current = null
        revealFloatingWorkspacePanel(useAppStore.getState())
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
    <div
      ref={setActionsRootNode}
      className="inline-flex shrink-0 overflow-hidden rounded-md border border-border bg-background shadow-xs"
    >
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
          <DropdownMenuItem onSelect={() => void openKeybindingsFile()}>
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
          <DropdownMenuItem onSelect={() => void revealKeybindingsFile()}>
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
