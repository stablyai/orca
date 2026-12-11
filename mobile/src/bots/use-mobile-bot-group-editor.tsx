import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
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
import { hostBotsTakePin, type ListedHostBots } from './host-bot-listing'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  botCreateMenuActions,
  botGroupMenuActions,
  canCreateBotGroup
} from './bot-group-menu-actions'
import { groupReorder } from './bot-group-operations'
import { botGroupRouteHref } from './bot-group-room-host'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

export type MobileBotGroupEditor = {
  /** The paired host makes groups, so the Bots "+" offers New group beside New bot. */
  supported: boolean
  /** The Bots "+": New bot, and New group where the host makes them, as the desktop's menu. */
  chooseNew: (newBot: () => void, botCount: number, anchor: RefObject<HostInstance | null>) => void
  /** A group row's long press: Manage members and Delete, as the desktop's row menu, on the row's host. */
  showActions: (group: BotGroup, on?: ExecutionHostId) => void
  /** Opens the room on its host; a relayed server's keeps the paired computer in the route and rides `executionHost`. */
  open: (group: Pick<BotGroup, 'id'>, on?: ExecutionHostId) => void
  sheets: ReactNode
}

/** New group, a group's menu and its members sheet, for the paired host's and relayed servers' groups. */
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
  const scopedClient = (on: ExecutionHostId): RpcClient | null =>
    client ? rpcClientForExecutionHost(client, hostCapabilities, on) : null
  const [actions, setActions] = useState<{
    pairedHostId: string
    group: BotGroup
    hostId: ExecutionHostId
  } | null>(null)
  const [editing, setEditing] = useState<{
    pairedHostId: string
    group: BotGroup | 'new'
    hostId: ExecutionHostId
    ticket: number
  } | null>(null)
  const [deleting, setDeleting] = useState<{
    pairedHostId: string
    group: BotGroup
    hostId: ExecutionHostId
  } | null>(null)
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null)
  // The members sheet picks from the host's full bots, read only when it opens.
  const [bots, setBots] = useState<PhoneBot[]>([])
  const editRequest = useRef(0)
  const hiddenRef = useRef(controller.hidden)
  useLayoutEffect(() => {
    hiddenRef.current = controller.hidden
    if (controller.hidden) {
      editRequest.current += 1
    }
  }, [controller.hidden])
  if (controller.hidden) {
    if (newMenu !== null) {
      setNewMenu(null)
    }
    if (reordering) {
      setReordering(false)
    }
    if (actions !== null) {
      setActions(null)
    }
    if (editing !== null) {
      setEditing(null)
    }
    if (deleting !== null) {
      setDeleting(null)
    }
    if (deleteFailure !== null) {
      setDeleteFailure(null)
    }
  }
  const open = (group: Pick<BotGroup, 'id'>, on?: ExecutionHostId) =>
    router.push(botGroupRouteHref(hostId ?? '', group.id, on))
  const edit = (group: BotGroup | 'new', on: ExecutionHostId) => {
    const scoped = scopedClient(on)
    if (!scoped || !hostId) {
      return
    }
    const targetPairedHostId = hostId
    const ticket = ++editRequest.current
    void readHostBots(scoped, hostBotsKey(targetPairedHostId, on)).then((read) => {
      if (read.kind === 'bots' && ticket === editRequest.current && !hiddenRef.current) {
        setBots(read.bots)
        setEditing({ pairedHostId: targetPairedHostId, group, hostId: on, ticket })
      }
    })
  }
  const changed = controller.newBot.created
  // Kept beside the record on its host, as its place is.
  const togglePin = (target: { group: BotGroup; hostId: ExecutionHostId }) => {
    const scoped = scopedClient(target.hostId)
    if (!scoped) {
      return
    }
    void groupReorder
      .request(
        scoped,
        {
          groupId: target.group.id,
          pinnedAt: target.group.pinnedAt === undefined ? Date.now() : null
        },
        { failWhenDisconnected: true }
      )
      .then(groupReorder.interpret)
      .then(changed)
      .catch((error: unknown) =>
        setDeleteFailure(error instanceof Error ? error.message : String(error))
      )
  }
  const currentActions = actions?.pairedHostId === hostId ? actions : null
  const currentDeleting = deleting?.pairedHostId === hostId ? deleting : null
  const currentEditing = editing?.pairedHostId === hostId ? editing : null
  const deleteClient = currentDeleting ? scopedClient(currentDeleting.hostId) : null
  const editClient = currentEditing ? scopedClient(currentEditing.hostId) : null
  const editingHostName =
    currentEditing && currentEditing.hostId !== LOCAL_EXECUTION_HOST_ID
      ? (controller.bots.find((listing) => listing.hostId === currentEditing.hostId)?.hostLabel ??
        controller.state.hostName)
      : controller.state.hostName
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
              onNewBot: newMenu.newBot,
              onNewGroup: canCreateBotGroup({ takesGroups: supported, botCount: newMenu.botCount })
                ? () => edit('new', LOCAL_EXECUTION_HOST_ID)
                : null,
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
        visible={currentActions !== null}
        title={currentActions?.group.name}
        onClose={() => setActions(null)}
        actions={botGroupMenuActions({
          t,
          pin:
            currentActions &&
            !controller.isReadOnly &&
            scopedClient(currentActions.hostId) &&
            hostBotsTakePin(controller.bots, currentActions.hostId)
              ? {
                  pinned: currentActions.group.pinnedAt !== undefined,
                  onPress: () => togglePin(currentActions)
                }
              : null,
          onManageMembers: () => {
            if (currentActions) {
              edit(currentActions.group, currentActions.hostId)
            }
          },
          onDelete:
            currentActions && scopedClient(currentActions.hostId)
              ? () => setDeleting(currentActions)
              : null
        })}
      />
      {currentDeleting && deleteClient && hostId ? (
        <MobileBotGroupDeleteConfirm
          client={deleteClient}
          draftHostId={hostId}
          executionHost={currentDeleting.hostId}
          group={currentDeleting.group}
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
      {currentEditing && editClient ? (
        <MobileBotGroupMembers
          key={
            currentEditing.group === 'new'
              ? 'new'
              : `${currentEditing.group.id}:${currentEditing.group.revision}`
          }
          group={currentEditing.group === 'new' ? undefined : currentEditing.group}
          bots={bots}
          client={editClient}
          hostName={editingHostName}
          onClose={() => {
            if (currentEditing.ticket === editRequest.current) {
              setEditing(null)
            }
          }}
          onSaved={(group) => {
            const on = currentEditing.hostId
            changed()
            if (currentEditing.ticket !== editRequest.current) {
              return
            }
            setEditing(null)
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
      canCreateBotGroup({ takesGroups: supported, botCount }) || (supported && canReorder)
        ? setNewMenu({ visible: true, newBot: next, botCount, anchor })
        : next(),
    showActions: (group, on) =>
      hostId && setActions({ pairedHostId: hostId, group, hostId: on ?? LOCAL_EXECUTION_HOST_ID }),
    open,
    sheets
  }
}
