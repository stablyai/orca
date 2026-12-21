import { createContext, useContext } from 'react'
import { Check, Server, Undo2 } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  OTHER_MACHINE_ID,
  moveBotsToMachine,
  resetBotMachinePlacement
} from '../../../../shared/bots/bot-machine-groups'
import { editBotMachineGroups } from '@/lib/bot-machine-groups-client'
import type { BotMachinePlacement, MachineRow } from './bot-sidebar-machines'

/** The machines shown and where each row sits, for the rows' menus. Null where rows are not grouped. */
export const BotMachineMenuContext = createContext<{
  sections: readonly MachineRow['machine'][]
  placements: ReadonlyMap<string, BotMachinePlacement>
} | null>(null)

/** Lists rows under another machine, or back under their own. It changes only where they are listed. */
export function MoveToBotMachine({ keys }: { keys: readonly string[] }) {
  const menu = useContext(BotMachineMenuContext)
  const t = useTranslate()
  const placed = keys.flatMap((key) => menu?.placements.get(key) ?? [])
  if (!menu || !placed.length) {
    return null
  }
  const moved = placed.filter((placement) => placement.moved)
  // Other is always a place to put a row, also before anything is listed there.
  const targets = menu.sections.some((machine) => machine.id === OTHER_MACHINE_ID)
    ? menu.sections
    : [...menu.sections, { id: OTHER_MACHINE_ID, title: t('bots.machines.other', 'Other') }]
  const members = placed.map(({ memberKey, homeMachineId }) => ({ key: memberKey, homeMachineId }))
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Server />
        {t('bots.machines.move', 'Move to machine')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        <div className="scrollbar-sleek max-h-80 overflow-y-auto">
          {targets.map((machine) => {
            const current = placed.every((placement) => placement.machineId === machine.id)
            return (
              <ContextMenuItem
                key={machine.id}
                disabled={current}
                onSelect={() =>
                  void editBotMachineGroups((groups, now) =>
                    moveBotsToMachine(groups, members, machine.id, now)
                  )
                }
              >
                <span className="min-w-0 flex-1 truncate" title={machine.title}>
                  {machine.title}
                </span>
                {current && <Check />}
              </ContextMenuItem>
            )
          })}
          {moved.length > 0 && (
            <>
              <ContextMenuSeparator className="mx-0" />
              <ContextMenuItem
                onSelect={() =>
                  void editBotMachineGroups((groups, now) =>
                    resetBotMachinePlacement(
                      groups,
                      moved.map((placement) => placement.memberKey),
                      now
                    )
                  )
                }
              >
                <Undo2 />
                {t('bots.machines.reset', 'Reset to automatic')}
              </ContextMenuItem>
            </>
          )}
        </div>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
