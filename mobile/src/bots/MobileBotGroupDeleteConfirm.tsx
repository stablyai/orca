import { useState } from 'react'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupDelete } from './bot-group-operations'
import { botFailureMessage } from './bot-failure-message'
import { isHostNotConnectedError } from '../query/host-query-errors'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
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
  onError,
  hostName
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
  /** The computer the group runs on, for "Studio Mac is offline." */
  hostName: string
}) {
  const t = useMobileTranslation()
  // The name stays while the drawer slides away.
  const [asked, setAsked] = useState(group)
  if (group && group !== asked) {
    setAsked(group)
  }
  return (
    <ConfirmModal
      visible={group !== null}
      title={t('bots.groups.deleteTitle', 'Delete {{name}}?', { name: asked?.name ?? '' })}
      message={t('bots.groups.deleteDescription', 'Its bots are not deleted.')}
      confirmLabel={t('bots.groups.deleteConfirm', 'Delete group')}
      destructive
      onCancel={onClose}
      onConfirm={() => {
        if (!group) {
          return
        }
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
          .catch((error: unknown) =>
            onError(
              botFailureMessage(error) ??
                (wasNeverSent(error)
                  ? t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
                  : String(error))
            )
          )
      }}
    />
  )
}

// Only a request that never left the phone is "offline": a refusal came from the host, and a sent
// request whose reply was lost may have deleted the group.
function wasNeverSent(error: unknown): boolean {
  return (
    !(error instanceof RpcRefusedError) &&
    !isRpcDeliveryUnknown(error) &&
    isHostNotConnectedError(error)
  )
}
