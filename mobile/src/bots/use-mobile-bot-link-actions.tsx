import { useRef, useState, type ReactNode } from 'react'
import { MessageSquare, PanelLeft, X } from 'lucide-react-native'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import { getBotSidebarFolderGroupKey } from '../../../src/shared/bots/bot-sidebar-folders'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { ActionSheetModal, type ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { openMobileBotSidebarFold } from './bot-sidebar-fold-store'
import { botFailureMessage } from './bot-failure-message'
import {
  mobileBotBodyLocationLabel,
  type MobileBotGroupLinkFacts,
  type MobileBotMemberRowFacts
} from './host-bot-row-facts'
import { addMobileGroupLink, removeMobileGroupLink } from './mobile-bot-group-membership'

type LinkTarget = {
  facts: MobileBotGroupLinkFacts | MobileBotMemberRowFacts
  item: Worktree | null
  bodyRow: boolean
}

/** A group link's long-press menu: open the bot, show its own row, or drop only this link. */
export function useMobileBotLinkActions(controller: HostScreenController) {
  const t = useMobileTranslation()
  const [actions, setActions] = useState<LinkTarget | null>(null)
  const [confirming, setConfirming] = useState<LinkTarget | null>(null)
  const { message, action, showToast, showActionToast } = useTransientToast()
  const sectionsRef = useRef(controller.sectionsResult.sections)
  sectionsRef.current = controller.sectionsResult.sections

  const scopedClient = (hostId: ExecutionHostId): RpcClient | null =>
    controller.client
      ? rpcClientForExecutionHost(controller.client, controller.hostCapabilities, hostId)
      : null
  const open = (target: LinkTarget): void => {
    if (target.item) {
      controller.actions.openWorktreeSession(
        target.item,
        'chatSessionId' in target.facts && typeof target.facts.chatSessionId === 'string'
          ? chatPaneKey(target.facts.chatSessionId)
          : undefined
      )
    }
  }
  const reveal = (facts: MobileBotGroupLinkFacts): void => {
    for (const folderId of facts.body.folderIds) {
      openMobileBotSidebarFold(facts.hostKey, getBotSidebarFolderGroupKey(folderId))
    }
    if (facts.body.groupFoldKey) {
      openMobileBotSidebarFold(facts.hostKey, facts.body.groupFoldKey)
    }
    let attempts = 0
    const seek = (): void => {
      const sections = sectionsRef.current
      for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
        const itemIndex = sections[sectionIndex].data.findIndex(
          ({ row, view }) =>
            view.botFacts?.botId === facts.botId &&
            (row.hostId ?? LOCAL_EXECUTION_HOST_ID) === facts.botHostId
        )
        if (itemIndex !== -1) {
          controller.activeWorktreeScroll.sectionListRef.current?.scrollToLocation({
            sectionIndex,
            itemIndex,
            viewPosition: 0.5,
            animated: true
          })
          return
        }
      }
      if (attempts < 12) {
        attempts += 1
        setTimeout(seek, 50)
      }
    }
    setTimeout(seek, 0)
  }
  const remove = async (facts: MobileBotGroupLinkFacts): Promise<void> => {
    const client = scopedClient(facts.group.hostId)
    if (!client) {
      showToast(t('bots.groups.sidebarGroupUnavailable', 'This group is unavailable.'))
      return
    }
    try {
      await removeMobileGroupLink(client, facts.group.id, facts.botId, facts.botHostId)
      controller.newBot.created(facts.group.hostId)
      showActionToast(
        t('bots.groups.removedLinkToast', 'Removed {{name}} from “{{group}}”', {
          name: facts.name,
          group: facts.group.name
        }),
        {
          label: t('bots.groups.undoRemoveLink', 'Undo'),
          onPress: () => {
            void addMobileGroupLink(client, facts.group.id, facts.botId)
              .then(() => controller.newBot.created(facts.group.hostId))
              .catch((error: unknown) => showToast(botFailureMessage(error) ?? String(error)))
          }
        }
      )
    } catch (error) {
      showToast(botFailureMessage(error) ?? String(error))
    }
  }
  const linkActions = (facts: MobileBotGroupLinkFacts, bodyRow: boolean): ActionSheetAction[] => [
    ...(bodyRow
      ? []
      : [
          {
            id: 'open-link-bot',
            label: t('bots.groups.openBotLink', 'Open bot'),
            icon: MessageSquare,
            closeBeforePress: true,
            onPress: () => {
              if (actions) {
                open(actions)
              }
            }
          },
          {
            id: 'show-link-body',
            label: t('bots.groups.showBodyMenu', 'Show bot in sidebar'),
            icon: PanelLeft,
            closeBeforePress: true,
            onPress: () => {
              if (actions) {
                reveal(actions.facts)
              }
            }
          }
        ]),
    {
      id: 'remove-link',
      label: t('bots.groups.removeLinkMenu', 'Remove from group chat…'),
      icon: X,
      destructive: true,
      disabled: !facts.group.canRemove,
      hint: facts.group.canRemove
        ? undefined
        : t('bots.groups.keepHostBot', 'Keep at least one bot on the group’s computer.'),
      hintLines: 2,
      closeBeforePress: true,
      onPress: () => setConfirming(actions)
    }
  ]
  const sheets: ReactNode = (
    <>
      <ActionSheetModal
        visible={actions !== null}
        title={actions?.facts.group.name}
        message={
          actions?.bodyRow
            ? t('bots.groups.bodyInGroupLabel', '{{name}} · bot is in this group chat', {
                name: actions.facts.name
              })
            : t('bots.groups.linkLabel', 'Link to {{name}} · {{location}}', {
                name: actions?.facts.name ?? '',
                location: actions ? mobileBotBodyLocationLabel(actions.facts.body.location, t) : ''
              })
        }
        actions={actions ? linkActions(actions.facts, actions.bodyRow) : []}
        onClose={() => setActions(null)}
      />
      <ConfirmModal
        visible={confirming !== null}
        title={t('bots.groups.removeLinkTitle', 'Remove from group chat?')}
        message={t(
          'bots.groups.removeLinkDescription',
          'Remove {{name}} from “{{group}}”? This only ends its membership in this group chat; the bot, its other group chats and its folders are kept.',
          { name: confirming?.facts.name ?? '', group: confirming?.facts.group.name ?? '' }
        )}
        confirmLabel={t('bots.groups.removeLinkConfirm', 'Remove from group chat')}
        destructive
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (confirming) {
            void remove(confirming.facts)
          }
        }}
      />
      <TransientToast message={message} action={action} bottomInset={controller.insets.bottom} />
    </>
  )
  return {
    show: (facts: MobileBotMemberRowFacts, item: Worktree) =>
      setActions({ facts, item, bodyRow: false }),
    showBody: (facts: MobileBotGroupLinkFacts) => setActions({ facts, item: null, bodyRow: true }),
    sheets
  }
}
