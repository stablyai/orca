import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useState } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { getRuntimeTargetForWorktreeOwner } from '@/lib/files/access/file-owner-runtime-target'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import type { WorkerDockMoveTarget } from '../../tools/tasks/dock/worker-dock-move'
import {
  chatMoveTargetRefusal,
  loadChatMoveTargets,
  runChatMove,
  type ChatMoveSource
} from './chat-move-actions'

export type { ChatMoveSource } from './chat-move-actions'

/**
 * "Move to host…": this Orca seals the chat where it runs, rebuilds its worktree on the chosen
 * host and resumes the conversation there. Part of the worker fleet: absent while its switch is off.
 */
const MENU_PARTS = {
  dropdown: {
    Sub: DropdownMenuSub,
    Trigger: DropdownMenuSubTrigger,
    Content: DropdownMenuSubContent,
    Item: DropdownMenuItem
  },
  context: {
    Sub: ContextMenuSub,
    Trigger: ContextMenuSubTrigger,
    Content: ContextMenuSubContent,
    Item: ContextMenuItem
  }
} as const

type MenuKind = keyof typeof MENU_PARTS

export function ChatMoveToHostMenuItem({
  source,
  worktreeId,
  menuKind = 'dropdown',
  tabId,
  onMoved
}: {
  source: ChatMoveSource
  worktreeId: string
  menuKind?: MenuKind
  /** The chat's tab here, closed once the chat runs on the target. */
  tabId?: string
  /** The chat left: its tab closes on every client; this is for the menu's own follow-up. */
  onMoved?: () => void
}): React.JSX.Element | null {
  const { Sub, Trigger, Content, Item } = MENU_PARTS[menuKind]
  const t = useTranslate()
  const fleetOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalWorkerFleet === true
  )
  // The paired server the chat runs on; null when it runs on this computer.
  const from = useAppStore((s) => {
    const owner = getRuntimeTargetForWorktreeOwner(s, worktreeId)
    return owner?.kind === 'environment' ? owner.environmentId : null
  })
  const [targets, setTargets] = useState<WorkerDockMoveTarget[] | null>(null)
  if (!fleetOn) {
    return null
  }
  const load = async (): Promise<void> => {
    setTargets(await loadChatMoveTargets(from))
  }
  const move = async (target: WorkerDockMoveTarget): Promise<void> => {
    if (!(await runChatMove({ source, from, target, t }))) {
      return
    }
    if (tabId) {
      dispatchWorkspaceTabCommand({ type: 'close', target: { kind: 'tab', worktreeId, tabId } })
    }
    onMoved?.()
  }
  return (
    <Sub
      onOpenChange={(open) => {
        if (open && targets === null) {
          void load()
        }
      }}
    >
      <Trigger>
        <ArrowRightLeft />
        {t('components.native-chat.move.moveToHost', 'Move to host…')}
      </Trigger>
      <Content>
        {targets === null ? (
          <Item disabled>{t('components.native-chat.move.loading', 'Loading hosts…')}</Item>
        ) : targets.length === 0 ? (
          <Item disabled>
            {t('components.native-chat.move.noHosts', 'No paired host to move to')}
          </Item>
        ) : (
          <ChatMoveHostRows
            Item={Item}
            choices={targets}
            here={t('components.native-chat.move.thisComputer', 'this computer')}
            onPick={(choice) => void move(choice)}
          />
        )}
      </Content>
    </Sub>
  )
}

/** The paired computers, bounded and searchable like every host list. */
function ChatMoveHostRows({
  Item,
  choices,
  here,
  onPick
}: {
  Item: (typeof MENU_PARTS)[MenuKind]['Item']
  choices: readonly WorkerDockMoveTarget[]
  here: string
  onPick: (choice: WorkerDockMoveTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const rows = useBoundedHostRows(
    choices.map((choice) => ({ id: choice.id, label: choice.name ?? here, choice }))
  )
  return (
    <>
      {rows.searchable ? (
        <HostListSearchField value={rows.query} onChange={rows.setQuery} inMenu />
      ) : null}
      {rows.shown.map((row) => (
        <Item
          key={row.id}
          disabled={chatMoveTargetRefusal(row.choice, t) !== null}
          title={chatMoveTargetRefusal(row.choice, t) ?? undefined}
          onSelect={() => onPick(row.choice)}
        >
          {row.label}
        </Item>
      ))}
      <HostListOverflowNote hiddenCount={rows.hiddenCount} />
    </>
  )
}
