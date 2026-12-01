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
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { MobileBotGroupMembers } from './MobileBotGroupMembers'
import { MobileBotsReorderSheet } from './MobileBotsReorderSheet'
import type { ListedHostBots } from './host-bot-listing'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { botCreateMenuActions, botGroupMenuActions } from './bot-group-menu-actions'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

export type MobileBotGroupEditor = {
  /** The paired host makes groups, so the Bots "+" offers New group beside New bot. */
  supported: boolean
  /** The Bots "+": New bot, and New group where the host makes them, as the desktop's menu. */
  chooseNew: (newBot: () => void, botCount: number, anchor: RefObject<HostInstance | null>) => void
  /** A group row's long press: Manage members and Delete, as the desktop's row menu, on the row's host. */
  showActions: (group: BotGroup, on?: ExecutionHostId) => void
  /** Opens the room on its host; a relayed server's keeps the paired computer in the route and rides
   *  along as `executionHost`, as a workspace route does. */
  open: (group: Pick<BotGroup, 'id'>, on?: ExecutionHostId) => void
  sheets: ReactNode
}

/** New group, a group's menu and its members sheet, for the paired host's groups in the Bots list, and
 *  a relayed server's, which act through that server's own client. */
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
  // Groups relay like their bots: a server's rooms open, edit and delete through its own client.
  const scopedClient = (on: ExecutionHostId): RpcClient | null =>
    client ? rpcClientForExecutionHost(client, hostCapabilities, on) : null
  // The long-pressed row's group and the host it runs on, so its sheets act there.
  const [actions, setActions] = useState<{ group: BotGroup; hostId: ExecutionHostId } | null>(null)
  /** The group being edited, or new; its host decides whose client reads the bots and saves it. */
  const [editing, setEditing] = useState<{
    group: BotGroup | 'new'
    hostId: ExecutionHostId
  } | null>(null)
  const [deleting, setDeleting] = useState<BotGroup | null>(null)
  const [deleteHostId, setDeleteHostId] = useState<ExecutionHostId | null>(null)
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null)
  // The members sheet picks from the host's full bots, read only when it opens.
  const [bots, setBots] = useState<PhoneBot[]>([])
  // `/h/<hostId>` names the paired connection, so a server's room keeps this computer and rides
  // `executionHost`, which the route hands the page to scope the room's calls by.
  const open = (group: Pick<BotGroup, 'id'>, on?: ExecutionHostId) => {
    const relayed = on !== undefined && on !== LOCAL_EXECUTION_HOST_ID && on !== hostId
    router.push({
      pathname: '/h/[hostId]/group/[groupId]',
      params: {
        hostId: hostId ?? '',
        groupId: group.id,
        ...(relayed ? { executionHost: on } : {})
      }
    })
  }
  const edit = (group: BotGroup | 'new', on: ExecutionHostId) => {
    const scoped = scopedClient(on)
    if (!scoped || !hostId) {
      return
    }
    void readHostBots(scoped, hostBotsKey(hostId, on)).then((read) => {
      if (read.kind === 'bots') {
        setBots(read.bots)
        setEditing({ group, hostId: on })
      }
    })
  }
  const changed = controller.newBot.created
  const deleteClient = deleteHostId ? scopedClient(deleteHostId) : null
  const editClient = editing ? scopedClient(editing.hostId) : null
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
              onNewGroup: () => edit('new', LOCAL_EXECUTION_HOST_ID),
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
        title={actions?.group.name}
        onClose={() => setActions(null)}
        actions={botGroupMenuActions({
          t,
          onManageMembers: () => {
            if (actions) {
              edit(actions.group, actions.hostId)
            }
          },
          onDelete:
            actions && scopedClient(actions.hostId)
              ? () => {
                  setDeleting(actions.group)
                  setDeleteHostId(actions.hostId)
                }
              : null
        })}
      />
      {deleting && deleteClient && deleteHostId ? (
        <MobileBotGroupDeleteConfirm
          client={deleteClient}
          draftHostId={hostId ?? deleteHostId}
          group={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={changed}
          onError={setDeleteFailure}
        />
      ) : null}
      <ConfirmModal
        visible={deleteFailure !== null}
        title={deleteFailure ?? ''}
        cancelLabel={null}
        onCancel={() => setDeleteFailure(null)}
      />
      {editing && editClient ? (
        <MobileBotGroupMembers
          key={editing.group === 'new' ? 'new' : `${editing.group.id}:${editing.group.revision}`}
          group={editing.group === 'new' ? undefined : editing.group}
          bots={bots}
          client={editClient}
          hostName={controller.state.hostName}
          onClose={() => setEditing(null)}
          onSaved={(group) => {
            const on = editing.hostId
            setEditing(null)
            changed()
            open(group, on)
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
    // The route's `hostId` is a plain string; an action with no row host means this computer.
    showActions: (group, on) => setActions({ group, hostId: on ?? LOCAL_EXECUTION_HOST_ID }),
    open,
    sheets
  }
}
