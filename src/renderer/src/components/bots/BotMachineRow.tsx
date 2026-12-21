import { useState } from 'react'
import { ChevronDown, Ellipsis, Pencil, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_MACHINE_TITLE_LIMIT,
  foldBotMachine,
  renameBotMachine
} from '../../../../shared/bots/bot-machine-groups'
import { editBotMachineGroups } from '@/lib/bot-machine-groups-client'
import type { MachineRow } from './bot-sidebar-machines'

type Machine = MachineRow['machine']

function RenameMachineDialog({ machine, onClose }: { machine: Machine; onClose: () => void }) {
  const t = useTranslate()
  const [title, setTitle] = useState(machine.title)
  const save = (): void => {
    void editBotMachineGroups((groups, now) => renameBotMachine(groups, machine.id, title, now))
    onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>{t('bots.machines.rename', 'Rename machine')}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <Input
            autoFocus
            className="h-10"
            focusFeedback="border"
            value={title}
            aria-label={t('bots.machines.name', 'Machine name')}
            placeholder={t('bots.machines.name', 'Machine name')}
            maxLength={BOT_MACHINE_TITLE_LIMIT}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setTitle(event.target.value)}
          />
          <DialogFooter className="mt-4">
            <Button variant="ghost" type="button" onClick={onClose}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit">{t('common.save', 'Save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function MachineActions({
  machine,
  context = false,
  onRename
}: {
  machine: Machine
  context?: boolean
  onRename: () => void
}) {
  const t = useTranslate()
  const Item = context ? ContextMenuItem : DropdownMenuItem
  return (
    <>
      <Item onSelect={onRename}>
        <Pencil />
        {t('bots.machines.rename', 'Rename machine')}
      </Item>
      <Item
        disabled={!machine.titled}
        onSelect={() =>
          void editBotMachineGroups((groups, now) =>
            renameBotMachine(groups, machine.id, null, now)
          )
        }
      >
        <Undo2 />
        {t('bots.machines.resetName', 'Use the machine’s own name')}
      </Item>
    </>
  )
}

/** A machine's header in the Bots list: its name, how many of its bots run and rest, and its fold. */
export function BotMachineRow({ row }: { row: MachineRow }) {
  const t = useTranslate()
  const { machine } = row
  const [renaming, setRenaming] = useState(false)
  const toggle = (): void =>
    void editBotMachineGroups((groups, now) =>
      foldBotMachine(groups, machine.id, !machine.folded, now)
    )
  return (
    <div data-bot-machine={machine.id}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="group/machine flex h-7 items-center gap-1 rounded-md pr-1 pl-1.5 hover:bg-worktree-sidebar-accent">
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              aria-expanded={!machine.folded}
              onClick={toggle}
            >
              <ChevronDown
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0 text-muted-foreground transition-transform',
                  machine.folded && '-rotate-90'
                )}
              />
              <span className="min-w-0 truncate text-xs font-semibold" title={machine.title}>
                {machine.title}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {t('bots.machines.counts', '{{running}} running · {{idle}} idle', {
                  running: machine.running,
                  idle: machine.idle
                })}
              </span>
            </button>
            <div className="shrink-0 overflow-hidden can-hover:w-0 can-hover:group-hover/machine:w-auto can-hover:focus-within:w-auto can-hover:focus-within:overflow-visible can-hover:has-[[data-state=open]]:w-auto">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t('bots.machines.options', 'Options for {{name}}', {
                      name: machine.title
                    })}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <MachineActions machine={machine} onRename={() => setRenaming(true)} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <MachineActions machine={machine} context onRename={() => setRenaming(true)} />
        </ContextMenuContent>
      </ContextMenu>
      {renaming && <RenameMachineDialog machine={machine} onClose={() => setRenaming(false)} />}
    </div>
  )
}
