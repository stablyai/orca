import { useState, type ReactNode } from 'react'
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Globe,
  MoreHorizontal,
  X
} from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatAttachmentPreviewMenuAction } from './use-native-chat-attachment-preview-actions'

const NO_MENU_ACTIONS: readonly NativeChatAttachmentPreviewMenuAction[] = []

export type NativeChatAttachmentPreviewCopyAction = {
  onCopy: () => void
  disabled?: boolean
  copied?: boolean
  tooLarge?: boolean
}

export type NativeChatAttachmentPreviewSaveAction = {
  onSave: () => void
  disabled?: boolean
  saving?: boolean
}

function menuActionIcon(id: NativeChatAttachmentPreviewMenuAction['id']): React.JSX.Element {
  switch (id) {
    case 'orca-browser':
      return <Globe className="size-3.5" />
    case 'system-browser':
      return <ExternalLink className="size-3.5" />
    case 'editor':
      return <FileCode2 className="size-3.5" />
  }
}

function HeaderIconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}): React.JSX.Element {
  const button = (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-toolbar"
      disabled={disabled}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </Button>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Disabled buttons fire no pointer events, so a wrapper span lets the tooltip show on hover. */}
        {disabled ? <span className="inline-flex">{button}</span> : button}
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function NativeChatAttachmentPreviewHeader({
  filePath,
  title,
  copy,
  save,
  menuActions = NO_MENU_ACTIONS
}: {
  filePath: string
  title: string
  copy?: NativeChatAttachmentPreviewCopyAction
  save: NativeChatAttachmentPreviewSaveAction
  menuActions?: readonly NativeChatAttachmentPreviewMenuAction[]
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [moreTooltipOpen, setMoreTooltipOpen] = useState(false)

  const copyLabel = copy?.tooLarge
    ? t('components.native-chat.textAttachmentPreview.tooLargeToCopy', 'Too large to copy')
    : copy?.copied
      ? t('components.native-chat.copyMessage.copied', 'Copied')
      : t('components.native-chat.textAttachmentPreview.copyContents', 'Copy contents')
  const saveLabel = t('components.native-chat.textAttachmentPreview.saveFile', 'Save file')
  const moreActionsLabel = t(
    'components.native-chat.textAttachmentPreview.moreActions',
    'More actions'
  )
  const closeLabel = t('auto.components.ui.dialog.f26c4baeda', 'Close')

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-dialog-surface pl-3.5 pr-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <FileTypeIcon filePath={filePath} className="size-4 shrink-0 text-muted-foreground" />
        <DialogTitle size="compact" className="min-w-0">
          <span className="block truncate">{title}</span>
        </DialogTitle>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {copy ? (
          <HeaderIconButton label={copyLabel} disabled={copy.disabled} onClick={copy.onCopy}>
            {copy.copied ? (
              <Check className="size-4 text-status-success" />
            ) : (
              <Copy className="size-4" />
            )}
          </HeaderIconButton>
        ) : null}
        <HeaderIconButton label={saveLabel} disabled={save.disabled} onClick={save.onSave}>
          {save.saving ? <LoadingSpinner className="size-4" /> : <Download className="size-4" />}
        </HeaderIconButton>
        {menuActions.length > 0 ? (
          <DropdownMenu
            open={menuOpen}
            onOpenChange={(open) => {
              setMenuOpen(open)
              if (open) {
                setMoreTooltipOpen(false)
              }
            }}
          >
            <Tooltip open={!menuOpen && moreTooltipOpen} onOpenChange={setMoreTooltipOpen}>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted-disclosure"
                    size="icon-toolbar"
                    aria-label={moreActionsLabel}
                  >
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                {moreActionsLabel}
              </TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              {menuActions.map((action) => (
                <DropdownMenuItem key={action.id} onSelect={action.onSelect}>
                  {menuActionIcon(action.id)}
                  <span>{action.label}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-toolbar"
                aria-label={closeLabel}
              >
                <X className="size-4" />
              </Button>
            </DialogClose>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      </div>
    </header>
  )
}
