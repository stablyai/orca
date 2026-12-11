import { Plus } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { TerminalQuickCommandHost } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'

function AddAction({
  label,
  menuItem,
  onSelect
}: {
  label: string
  menuItem: boolean
  onSelect: () => void
}): React.JSX.Element {
  const contents = (
    <>
      <Plus className="size-3.5" />
      {label}
    </>
  )
  return menuItem ? (
    <DropdownMenuItem variant="create" onSelect={onSelect}>
      {contents}
    </DropdownMenuItem>
  ) : (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full cursor-pointer items-center gap-2 rounded-[5px] px-2 py-1.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {contents}
    </button>
  )
}

export function TabBarQuickCommandAddActions({
  hosts,
  menuItems,
  onAdd
}: {
  hosts: readonly TerminalQuickCommandHost[]
  menuItems: boolean
  onAdd: (hostId: TerminalQuickCommandHost['hostId']) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-t border-border/50 p-1">
      {hosts.map((host) => (
        <AddAction
          key={host.hostId}
          menuItem={menuItems}
          onSelect={() => onAdd(host.hostId)}
          label={
            hosts.length === 1
              ? t('auto.components.tab.group.TabGroupPanel.addCommand', 'Add command…')
              : t(
                  'auto.components.tab.group.TabGroupPanel.addCommandOnHost',
                  'Add command on {{value0}}…',
                  { value0: host.label }
                )
          }
        />
      ))}
    </div>
  )
}
