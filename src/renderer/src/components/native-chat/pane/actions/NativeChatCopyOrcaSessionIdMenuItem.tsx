import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export type CopyOrcaIdMenuItemCopy = {
  label: string
  tooltip: string
  copied: string
  failed: string
}

// Module level: React Compiler can't lower try/catch/finally inside a component.
async function copyOrcaId(
  resolveOrcaSessionId: () => Promise<string | null>,
  copy: CopyOrcaIdMenuItemCopy,
  onSettled: (() => void) | undefined
): Promise<void> {
  try {
    const orcaSessionId = await resolveOrcaSessionId()
    if (orcaSessionId) {
      await window.api.ui.writeClipboardText(orcaSessionId)
      toast.success(copy.copied)
    } else {
      toast.error(copy.failed)
    }
  } catch {
    toast.error(copy.failed)
  } finally {
    onSettled?.()
  }
}

/** Copies an Orca id the host resolves at click, `orca_session_id:<id>`; null resolves as a failure. */
export function CopyOrcaIdMenuItem({
  resolveOrcaSessionId,
  copy,
  onSettled
}: {
  resolveOrcaSessionId: () => Promise<string | null>
  copy: CopyOrcaIdMenuItemCopy
  onSettled?: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem onSelect={() => void copyOrcaId(resolveOrcaSessionId, copy, onSettled)}>
          <Copy />
          {copy.label}
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-[220px]">
        {copy.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

/** Copies the chat's Orca session ID from the host: `orca_session_id:<root>`, which `/clear` keeps. */
export function NativeChatCopyOrcaSessionIdMenuItem({
  resolveOrcaSessionId
}: {
  resolveOrcaSessionId: () => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <CopyOrcaIdMenuItem
      resolveOrcaSessionId={resolveOrcaSessionId}
      copy={{
        label: t('components.native-chat.contextMenu.copyOrcaSessionId', 'Copy Kairo Session ID'),
        tooltip: t(
          'components.native-chat.contextMenu.orcaSessionIdTooltip',
          "Kairo's ID for this chat, separate from the agent CLI's own session ID. Agents use it to refer to each other through Kairo."
        ),
        copied: t(
          'components.native-chat.contextMenu.orcaSessionIdCopied',
          'Kairo session ID copied'
        ),
        failed: t(
          'components.native-chat.contextMenu.orcaSessionIdCopyFailed',
          'Unable to copy Kairo session ID'
        )
      }}
    />
  )
}
