import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

type CopyIdRow = {
  id: string
  label: string
  flatLabel: string
  tooltip: string
  onSelect: () => void
  shortcut?: string
}

type OrcaSessionIdCopy = {
  resolve: () => Promise<string | null>
  onSettled?: () => void
  surface: 'agent' | 'chat'
}

type CopyIdSubmenuProps = {
  agentSessionId?: { onSelect: () => void; shortcut?: string }
  orcaSessionId?: OrcaSessionIdCopy
  onCopyTerminalId?: () => void
  onCopyPaneId?: () => void
}

// Module level: React Compiler can't lower try/catch/finally inside a component.
async function copyOrcaId(
  resolveOrcaSessionId: () => Promise<string | null>,
  copy: { copied: string; failed: string },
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

export async function copyProviderSessionId(sessionId: string): Promise<void> {
  try {
    await window.api.ui.writeTerminalClipboardText(sessionId)
    toast.success(
      translate(
        'components.terminalPane.TerminalContextMenu.copySessionIdSuccess',
        'Agent session ID copied'
      )
    )
  } catch {
    toast.error(
      translate(
        'components.terminalPane.TerminalContextMenu.copySessionIdError',
        'Unable to copy agent session ID'
      )
    )
  }
}

function CopyIdTooltipMenuItem({
  label,
  tooltip,
  onSelect,
  shortcut
}: {
  label: string
  tooltip: string
  onSelect: () => void
  shortcut?: string
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem onSelect={onSelect}>
          <Copy />
          {label}
          {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-[220px]">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

export function CopyIdSubmenu({
  agentSessionId,
  orcaSessionId,
  onCopyTerminalId,
  onCopyPaneId
}: CopyIdSubmenuProps): React.JSX.Element | null {
  const t = useTranslate()
  const rows: CopyIdRow[] = []

  if (agentSessionId) {
    rows.push({
      id: 'agent-session-id',
      label: t('components.terminalPane.CopyIdSubmenu.agentSessionId', 'Agent Session ID'),
      flatLabel: t(
        'components.terminalPane.TerminalContextMenu.copySessionId',
        'Copy Agent Session ID'
      ),
      tooltip: t(
        'components.terminalPane.CopyIdSubmenu.agentSessionIdTooltip',
        "The agent CLI's own ID for this conversation (e.g. Claude, Codex). Use it to resume the conversation outside Orca."
      ),
      onSelect: agentSessionId.onSelect,
      shortcut: agentSessionId.shortcut
    })
  }

  if (orcaSessionId) {
    const isChat = orcaSessionId.surface === 'chat'
    const copied = isChat
      ? t('components.native-chat.contextMenu.orcaSessionIdCopied', 'Orca session ID copied')
      : t(
          'components.terminalPane.TerminalContextMenu.orcaSessionIdCopied',
          'Orca session ID copied'
        )
    const failed = isChat
      ? t(
          'components.native-chat.contextMenu.orcaSessionIdCopyFailed',
          'Unable to copy Orca session ID'
        )
      : t(
          'components.terminalPane.TerminalContextMenu.orcaSessionIdCopyFailed',
          'Unable to copy Orca session ID'
        )
    rows.push({
      id: 'orca-session-id',
      label: t('components.terminalPane.CopyIdSubmenu.orcaSessionId', 'Orca Session ID'),
      flatLabel: isChat
        ? t('components.native-chat.contextMenu.copyOrcaSessionId', 'Copy Orca Session ID')
        : t(
            'components.terminalPane.TerminalContextMenu.copyOrcaSessionId',
            'Copy Orca Session ID'
          ),
      tooltip: isChat
        ? t(
            'components.native-chat.contextMenu.orcaSessionIdTooltip',
            "Orca's ID for this chat, separate from the agent CLI's own session ID. Agents use it to refer to each other through Orca."
          )
        : t(
            'components.terminalPane.TerminalContextMenu.orcaSessionIdTooltip',
            "Orca's ID for this agent, separate from the agent CLI's own session ID. Agents use it to refer to each other through Orca."
          ),
      onSelect: () =>
        void copyOrcaId(orcaSessionId.resolve, { copied, failed }, orcaSessionId.onSettled)
    })
  }

  if (onCopyTerminalId) {
    rows.push({
      id: 'terminal-id',
      label: t('components.terminalPane.CopyIdSubmenu.terminalId', 'Terminal ID'),
      flatLabel: t(
        'auto.components.terminal.pane.TerminalContextMenu.copyTerminalId',
        'Copy Terminal ID'
      ),
      tooltip: t(
        'components.terminalPane.CopyIdSubmenu.terminalIdTooltip',
        'Names this terminal in `orca terminal` commands. Changes when the terminal restarts.'
      ),
      onSelect: onCopyTerminalId
    })
  }

  if (onCopyPaneId) {
    rows.push({
      id: 'pane-id',
      label: t('components.terminalPane.CopyIdSubmenu.paneId', 'Pane ID'),
      flatLabel: t('auto.components.terminal.pane.TerminalContextMenu.2cf85a6a55', 'Copy Pane ID'),
      tooltip: t(
        'components.terminalPane.CopyIdSubmenu.paneIdTooltip',
        "Orca's internal ID for this pane (ORCA_PANE_KEY). For debugging."
      ),
      onSelect: onCopyPaneId
    })
  }

  if (rows.length === 0) {
    return null
  }

  if (rows.length === 1) {
    const [row] = rows
    return (
      <CopyIdTooltipMenuItem
        label={row.flatLabel}
        tooltip={row.tooltip}
        onSelect={row.onSelect}
        shortcut={row.shortcut}
      />
    )
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Copy />
        {t('components.terminalPane.CopyIdSubmenu.copyId', 'Copy ID')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {rows.map((row) => (
          <CopyIdTooltipMenuItem
            key={row.id}
            label={row.label}
            tooltip={row.tooltip}
            onSelect={row.onSelect}
            shortcut={row.shortcut}
          />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
