import { useState, type ReactNode, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { BOTS_GROUPS_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { hostBotsKey, readHostBots } from './host-bots-read'
import type { PhoneBot } from './host-bots-operations'
import { MobileBotGroupDeleteConfirm } from './MobileBotGroupDeleteConfirm'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { MobileBotGroupMembers } from './MobileBotGroupMembers'
import { MobileBotsReorderSheet } from './MobileBotsReorderSheet'
import type { ListedHostBots } from './host-bot-listing'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { botCreateMenuActions, botGroupMenuActions } from './bot-group-menu-actions'

type DeleteSheet = { kind: 'confirm'; group: BotGroup } | { kind: 'error'; message: string }

export type MobileBotGroupEditor = {
  /** The paired host makes groups, so the Bots "+" offers New group beside New bot. */
  supported: boolean
  /** The Bots "+": New bot, and New group where the host makes them, as the desktop's menu. */
  chooseNew: (newBot: () => void, botCount: number, anchor: RefObject<HostInstance | null>) => void
  /** A group row's long press: Manage members and Delete, as the desktop's row menu. */
  showActions: (group: BotGroup) => void
  open: (group: Pick<BotGroup, 'id'>) => void
  sheets: ReactNode
}

/** New group, a group's menu and its members sheet, for the paired host's groups in the Bots list. */
export function useMobileBotGroupEditor(controller: HostScreenController): MobileBotGroupEditor {
  const t = useMobileTranslation()
  const { client, hostId, router, hostCapabilities } = controller
  const supported = hostCapabilities?.includes(BOTS_GROUPS_RUNTIME_CAPABILITY) === true
  // Kept after the menu closes, so it fades out with its rows and runs the picked one once gone.
  const [newMenu, setNewMenu] = useState<{
    visible: boolean
    newBot: () => void
    botCount: number
    anchor: RefObject<HostInstance | null>
  } | null>(null)
  const [reordering, setReordering] = useState(false)
  // Groups are the paired computer's, and Manual is its sort: a drag orders its bots and groups.
  const local = controller.bots.find(
    (listing): listing is ListedHostBots =>
      listing.kind === 'listed' && listing.hostId === LOCAL_EXECUTION_HOST_ID
  )
  // Unread groups (a failed read) would leave their places out of the order, so wait for them.
  const canReorder =
    local?.view.sortBy === 'manual' &&
    local.groups !== undefined &&
    local.bots.length + local.groups.length > 1
  const [actions, setActions] = useState<BotGroup | null>(null)
  const [editing, setEditing] = useState<BotGroup | 'new' | null>(null)
  // One active delete sheet at a time; a failure preempts/drops any confirm so only one owns Back and a11y.
  const [deleteSheet, setDeleteSheet] = useState<DeleteSheet | null>(null)
  // The members sheet picks from the host's full bots, read only when it opens.
  const [bots, setBots] = useState<PhoneBot[]>([])
  const open = (group: Pick<BotGroup, 'id'>) =>
    router.push(`/h/${encodeURIComponent(hostId ?? '')}/group/${encodeURIComponent(group.id)}`)
  const edit = (group: BotGroup | 'new') => {
    if (!client || !hostId) {
      return
    }
    void readHostBots(client, hostBotsKey(hostId)).then((read) => {
      if (read.kind === 'bots') {
        setBots(read.bots)
        setEditing(group)
      }
    })
  }
  const changed = controller.newBot.created
  const sheets = (
    <>
      {/* Tap-opened, so it drops from the "+" like the page's ⋯ menu, and stays silent. */}
      {newMenu ? (
        <PullDownMenu
          visible={newMenu.visible}
          anchorRef={newMenu.anchor}
          groups={[
            botCreateMenuActions({
              t,
              botCount: newMenu.botCount,
              onNewBot: newMenu.newBot,
              onNewGroup: () => edit('new'),
              onReorder: canReorder ? () => setReordering(true) : null
            })
          ]}
          onClose={() => setNewMenu((menu) => menu && { ...menu, visible: false })}
        />
      ) : null}
      <MobileBotsReorderSheet
        // Leaving Manual on the computer ends the drag, as the desktop drags only in Manual.
        visible={reordering && canReorder}
        onClose={() => setReordering(false)}
        client={client}
        listing={local ?? null}
      />
      <ActionSheetModal
        visible={actions !== null}
        title={actions?.name}
        onClose={() => setActions(null)}
        actions={botGroupMenuActions({
          t,
          onManageMembers: () => {
            if (actions) {
              edit(actions)
            }
          },
          onDelete:
            actions && client
              ? () =>
                  setDeleteSheet((current) =>
                    current?.kind === 'error' ? current : { kind: 'confirm', group: actions }
                  )
              : null
        })}
      />
      {/* iOS cannot present over a closing sibling Modal; delete confirm and failure share one. */}
      <BottomDrawerModalHost>
        {client && hostId ? (
          <MobileBotGroupDeleteConfirm
            client={client}
            hostId={hostId}
            group={deleteSheet?.kind === 'confirm' ? deleteSheet.group : null}
            onClose={() =>
              setDeleteSheet((current) => (current?.kind === 'confirm' ? null : current))
            }
            onDeleted={changed}
            onError={(message) => setDeleteSheet({ kind: 'error', message })}
          />
        ) : null}
        <ConfirmModal
          visible={deleteSheet?.kind === 'error'}
          title={deleteSheet?.kind === 'error' ? deleteSheet.message : ''}
          cancelLabel={null}
          onCancel={() => setDeleteSheet((current) => (current?.kind === 'error' ? null : current))}
        />
      </BottomDrawerModalHost>
      {editing && client ? (
        <MobileBotGroupMembers
          key={editing === 'new' ? 'new' : `${editing.id}:${editing.revision}`}
          group={editing === 'new' ? undefined : editing}
          bots={bots}
          client={client}
          hostName={controller.state.hostName}
          onClose={() => setEditing(null)}
          onSaved={(group) => {
            setEditing(null)
            changed()
            open(group)
          }}
        />
      ) : null}
    </>
  )
  return {
    supported,
    // With New bot the only choice, + opens it straight away instead of a one-row menu.
    chooseNew: (next, botCount, anchor) =>
      supported && (botCount >= 2 || canReorder)
        ? setNewMenu({ visible: true, newBot: next, botCount, anchor })
        : next(),
    showActions: setActions,
    open,
    sheets
  }
}
