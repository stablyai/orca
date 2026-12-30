import { FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger } from '@/components/ui/tooltip'
import { ImagePreviewTooltipContent } from '@/components/ui/ImagePreviewTooltipContent'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import { useLinkActionAvailability } from '@/components/link-actions/use-link-action-availability'
import { nativeChatLinkActions } from '../../links/actions/native-chat-link-target-actions'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'

/** An image preview's File or Link actions; they are built only while the menu is open. */
export function NativeChatImageActionsMenu({
  href,
  fileLinkContext,
  isFile,
  open,
  onOpenChange,
  onRun,
  restoresFocus
}: {
  href: string | undefined
  fileLinkContext: NativeChatFileLinkContext | null
  isFile: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onRun: (action: LinkAction) => void
  /** False while an action hands focus elsewhere or the preview has closed. */
  restoresFocus: () => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const actions =
    open && fileLinkContext && href ? nativeChatLinkActions(href, fileLinkContext, t) : null
  const label = isFile
    ? t('components.native-chat.imagePreview.fileActions', 'File actions')
    : t('components.native-chat.imagePreview.linkActions', 'Link actions')
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={label}>
              <FileText />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <ImagePreviewTooltipContent side="bottom">{label}</ImagePreviewTooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (!restoresFocus()) {
            event.preventDefault()
          }
        }}
      >
        {actions
          ? [actions.primary, actions.alternate, ...(actions.secondaryActions ?? [])].map(
              (action) =>
                action ? (
                  <NativeChatImageActionMenuItem key={action.label} action={action} onRun={onRun} />
                ) : null
            )
          : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function NativeChatImageActionMenuItem({
  action,
  onRun
}: {
  action: LinkAction
  onRun: (action: LinkAction) => void
}): React.JSX.Element | null {
  const available = useLinkActionAvailability(action)
  if (!available) {
    return null
  }
  return <DropdownMenuItem onSelect={() => onRun(action)}>{action.label}</DropdownMenuItem>
}
