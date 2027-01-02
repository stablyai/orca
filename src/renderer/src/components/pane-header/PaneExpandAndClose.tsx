import { X } from 'lucide-react'
import { ContextMenuItem, ContextMenuShortcut } from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PaneActionButton } from './PaneActionButton'
import { PaneExpansionIcon } from './PaneExpansionIcon'

export type PaneExpansion = { expanded: boolean; toggle: () => void }
export type PaneEndActions = {
  expansion?: PaneExpansion
  close?: { label: string; run: () => void; binding?: 'tab.close' | 'terminal.closePane' }
}

function useExpandLabel(expanded: boolean) {
  const t = useTranslate()
  return expanded
    ? t('auto.components.terminal.pane.TerminalContextMenu.df766809e0', 'Collapse Pane')
    : t('auto.components.terminal.pane.TerminalContextMenu.925f49f210', 'Expand Pane')
}

export function PaneHeaderEndButtons({ expansion, close }: PaneEndActions) {
  const expandLabel = useExpandLabel(expansion?.expanded ?? false)
  return (
    <>
      {expansion && (
        <PaneActionButton
          icon={<PaneExpansionIcon expanded={expansion.expanded} />}
          label={expandLabel}
          binding="terminal.expandPane"
          run={expansion.toggle}
        />
      )}
      {close && (
        <PaneActionButton
          {...close}
          icon={
            <span className="pane-close-icon relative grid size-4 place-items-center rounded-sm">
              <X className="size-[13px]" />
            </span>
          }
          destructive
        />
      )}
    </>
  )
}

export function PaneExpandMenuItem({
  expansion,
  menuKind = 'dropdown'
}: {
  expansion: PaneExpansion
  menuKind?: 'dropdown' | 'context'
}) {
  const label = useExpandLabel(expansion.expanded)
  const shortcut = useAppStoreKey('keybindings', (bindings) =>
    formatOptionalPrimaryShortcutLabel('terminal.expandPane', bindings)
  )
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Shortcut = menuKind === 'context' ? ContextMenuShortcut : DropdownMenuShortcut
  return (
    <Item onSelect={expansion.toggle}>
      <PaneExpansionIcon expanded={expansion.expanded} menu />
      {label}
      {shortcut && <Shortcut>{shortcut}</Shortcut>}
    </Item>
  )
}

export function PaneMenuEndItems({
  expansion,
  close,
  leadingSeparator = true
}: PaneEndActions & { leadingSeparator?: boolean }) {
  const closeShortcut = useAppStoreKey(
    'keybindings',
    (bindings) => close?.binding && formatOptionalPrimaryShortcutLabel(close.binding, bindings)
  )
  if (!expansion && !close) {
    return null
  }
  return (
    <>
      {leadingSeparator && <DropdownMenuSeparator />}
      {expansion && <PaneExpandMenuItem expansion={expansion} />}
      {close && (
        <DropdownMenuItem variant="destructive" onSelect={close.run}>
          <X />
          {close.label}
          {closeShortcut && <DropdownMenuShortcut>{closeShortcut}</DropdownMenuShortcut>}
        </DropdownMenuItem>
      )}
    </>
  )
}
