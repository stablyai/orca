import { Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { TerminalQuickCommandHost } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'

export function TabBarQuickCommandAddActions({
  hosts,
  onAdd
}: {
  hosts: readonly TerminalQuickCommandHost[]
  onAdd: (hostId: TerminalQuickCommandHost['hostId']) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-t border-border/50 p-1">
      {hosts.map((host) => (
        <button
          key={host.hostId}
          type="button"
          data-quick-command-add=""
          onClick={() => onAdd(host.hostId)}
          onKeyDown={(event) => {
            // cmdk's root cancels Enter, which would suppress this button's click.
            if (event.key === 'Enter') {
              event.stopPropagation()
            }
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-[5px] px-2 py-1.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Plus className="size-3.5" />
          {hosts.length === 1
            ? t('auto.components.tab.group.TabGroupPanel.addCommand', 'Add command…')
            : t(
                'auto.components.tab.group.TabGroupPanel.addCommandOnHost',
                'Add command on {{value0}}…',
                { value0: host.label }
              )}
        </button>
      ))}
    </div>
  )
}
