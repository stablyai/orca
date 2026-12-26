import { useLayoutEffect, useRef, useState } from 'react'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupDelete } from './bot-group-operations'
import { botFailureMessage } from './core/bot-failure-message'
import { closeMobileNativeChatTabDraft } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { clearClosedBotGroupThreads } from './use-closed-bot-group-threads'
import { mobileBotGroupDraftKey } from './use-mobile-bot-group-draft'

/** Asks before deleting `group` on its host, drops its rooms' drafts, then runs `onDeleted`; a drawer,
 *  as the page has no alerts. */
export function MobileBotGroupDeleteConfirm({
  client,
  draftHostId,
  executionHost,
  group,
  onClose,
  onDeleted,
  onError
}: {
  client: RpcClient
  /** The paired host used in local draft keys; the client owns deletion on the execution host. */
  draftHostId: string
  executionHost?: ExecutionHostId
  /** The group to ask about; null keeps the drawer closed. */
  group: Pick<BotGroup, 'id' | 'name' | 'threads'> | null
  onClose: () => void
  onDeleted: () => void
  onError: (message: string) => void
}) {
  const t = useMobileTranslation()
  // The name stays while the drawer slides away.
  const [asked, setAsked] = useState(group)
  if (group && group !== asked) {
    setAsked(group)
  }
  const closedRef = useRef(false)
  useLayoutEffect(() => {
    closedRef.current = false
  }, [group])
  return (
    <ConfirmModal
      visible={group !== null}
      title={t('bots.groups.deleteTitle', 'Delete {{name}}?', { name: asked?.name ?? '' })}
      message={t('bots.groups.deleteDescription', 'Its bots are not deleted.')}
      confirmLabel={t('bots.groups.deleteConfirm', 'Delete group')}
      destructive
      onCancel={() => {
        closedRef.current = true
        onClose()
      }}
      onConfirm={() => {
        if (!group || closedRef.current) {
          return
        }
        closedRef.current = true
        // Never queue a destructive delete while offline to fire unexpectedly on reconnect.
        void groupDelete
          .request(client, { groupId: group.id }, { failWhenDisconnected: true })
          .then((reply) => {
            groupDelete.interpret(reply)
            for (const room of [group.id, ...(group.threads ?? []).map((thread) => thread.id)]) {
              closeMobileNativeChatTabDraft(
                mobileBotGroupDraftKey(draftHostId, group.id, room, executionHost)
              )
            }
            void clearClosedBotGroupThreads(draftHostId, group.id, executionHost)
            onDeleted()
          })
          .catch((error: unknown) => onError(botFailureMessage(error) ?? String(error)))
      }}
    />
  )
}
