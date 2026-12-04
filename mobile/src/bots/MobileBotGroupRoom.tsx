import { botGroupRoom } from '../../../src/shared/bots/bot-group'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import { hostBotsKey } from './host-bots-read'
import { botFailureMessage } from './bot-failure-message'
import { MobileBotGroupTranscript } from './MobileBotGroupTranscript'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileBotGroupReader, useMobileBotGroupSessions } from './MobileBotGroupTurns'
import { useCallback, useMemo, useState } from 'react'
import { Keyboard, Pressable, Text, View } from 'react-native'
import { ChevronLeft, Ellipsis, ListChecks } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileSessionKeyboardLift } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import {
  BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY,
  BOTS_ITEMS_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import { MobileBotGroupItems } from './MobileBotGroupItems'
import { MobileBotGroupRepliesSheet } from './MobileBotGroupRepliesSheet'
import { MobileBotGroupApprovalDock } from './MobileBotGroupApprovalDock'
import { botGroupReplyDraft } from '../../../src/shared/bots/bot-group-mentions'
import { useMobileBotGroupComposer } from './use-mobile-bot-group-composer'
import { MobileBotGroupDeleteConfirm } from './MobileBotGroupDeleteConfirm'
import { botGroupMenuActions } from './bot-group-menu-actions'
import { botGroupRoomOrder } from '../../../src/shared/bots/bot-group-room-order'
import { groupNewThread, groupSend, groupStop } from './bot-group-operations'
import { MobileBotGroupRoomBar } from './MobileBotGroupRoomBar'
import { MobileBotFaceStack } from './MobileBotFaceStack'
import { useMobileBotGroupTranscript } from './use-mobile-bot-group-transcript'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { MobileBotGroupMembers } from './MobileBotGroupMembers'
import { MobileBotGroupPost } from './MobileBotGroupPost'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ModelPill } from '../session/native-chat/input/session-options/MobileNativeChatSessionOptionRows'
import { MobileNativeChatComposer } from '../session/native-chat/composer/MobileNativeChatComposer'
import { MobileNativeChatComposerMenuHost } from '../session/native-chat/composer/menus/MobileNativeChatComposerMenuHost'
import { structuredAgentSessionHostSupport } from '../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileNativeChatSendErrorBanner } from '../session/native-chat/status/MobileNativeChatSendErrorBanner'
import { useMobileBotGroupDraft } from './use-mobile-bot-group-draft'
import { MobileNativeChatInputLockStatus } from '../session/native-chat/composer/field/MobileNativeChatInputLockStatus'
import type { MobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import {
  MobileBotGroupDictationScope,
  useMobileBotGroupDictation
} from './use-mobile-bot-group-dictation'
import { useThemedStyles } from '../theme/themed-styles'

/** The group's picture before its name, a chat avatar's 24pt slot. */
const NAV_FACES = 24

export function MobileBotGroupRoom({
  client,
  pairedHostClient = client,
  place,
  initialThreadId,
  visible = true,
  connected = true,
  outage = null,
  hostName
}: {
  client: RpcClient
  pairedHostClient?: RpcClient
  place: BotGroupRoomPlace
  /** The thread a dictation's pill reopens. */
  initialThreadId?: string
  visible?: boolean
  connected?: boolean
  outage?: MobileNativeChatHostOutage | null
  /** The computer the group runs on, for "Studio Mac is offline." */
  hostName: string
}) {
  const { groupId, pairedHostId: hostId, executionHost } = place
  const styles = useThemedStyles(groupStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  // The page draws under the keyboard, so the composer rises by what it covers, as a chat's does.
  const keyboardLift = useMobileSessionKeyboardLift(insets.bottom)
  const { hostCapabilities } = useHostProtocolGates()
  const support = useMemo(
    () => structuredAgentSessionHostSupport(hostCapabilities ?? []),
    [hostCapabilities]
  )
  // null follows initialThreadId; an explicit original-room choice carries undefined.
  const [threadSelection, setThreadSelection] = useState<{ threadId: string | undefined } | null>(
    null
  )
  const threadId = threadSelection ? threadSelection.threadId : initialThreadId
  const setThreadId = useCallback((next: string | undefined) => {
    setThreadSelection({ threadId: next })
  }, [])
  const roomId = threadId ?? groupId
  const composerDraft = useMobileBotGroupDraft(hostId, groupId, roomId, executionHost)
  const { text: draft, edit: setDraft } = composerDraft
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState<'actions' | 'members' | 'replies' | 'delete' | null>(null)
  const [startingThread, setStartingThread] = useState(false)
  const [itemsOpen, setItemsOpen] = useState(false)
  const itemsOnPhone = useRouteCapability(BOTS_ITEMS_RUNTIME_CAPABILITY)
  const takesPhotos = useRouteCapability(BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY)
  const { sessions, report } = useMobileBotGroupSessions()
  const transcript = useMobileBotGroupTranscript(
    client,
    place,
    threadId,
    visible && connected,
    setError
  )
  const { data, group: anyRoomGroup, apply, bots, readers } = transcript
  const messages = data?.messages
  const orderedMessages = useMemo(() => botGroupRoomOrder(messages ?? []), [messages])
  const group = data?.group
  const { recipientId, roomMentions, faces, audience, photos, attachPhotos } =
    useMobileBotGroupComposer(group, bots, composerDraft, client, takesPhotos, setError)
  const dictation = useMobileBotGroupDictation({
    client,
    connected,
    hostId,
    executionHost,
    groupId,
    threadId,
    title: anyRoomGroup?.name ?? '',
    draft: composerDraft
  })
  const dockComposer = { draftKey: composerDraft.key, photos, mic: dictation.mic }
  const selectedMember = group?.members.find((member) => member.botId === recipientId)
  const stop = async (botId?: string) => {
    try {
      const result = groupStop.interpret(
        await groupStop.request(client, { groupId, botId, threadId })
      )
      const refused = result.results.find((result) => !result.ok)
      if (refused) {
        setError(
          refused.refusal?.message ??
            t('bots.groups.stopCouldNotBeConfirmed', 'Stop could not be confirmed.')
        )
      }
    } catch (error) {
      setError(botFailureMessage(error) ?? String(error))
    }
  }
  const startThread = async () => {
    if (startingThread) {
      return
    }
    setStartingThread(true)
    try {
      const result = groupNewThread.interpret(await groupNewThread.request(client, { groupId }))
      setThreadId(result.threadId)
    } catch (error) {
      setError(botFailureMessage(error) ?? String(error))
    } finally {
      setStartingThread(false)
    }
  }
  const workingCount =
    group?.members.filter((member) => sessions.get(member.sessionId)?.isWorking).length ?? 0
  return (
    <View
      style={[
        styles.screen,
        { paddingTop: insets.top, paddingBottom: insets.bottom + keyboardLift }
      ]}
    >
      {readers.map((turn) => (
        <MobileBotGroupReader
          key={turn.sessionId}
          turn={turn}
          client={client}
          pairedHostClient={pairedHostClient}
          sourceIdentity={hostBotsKey(hostId, executionHost)}
          support={support}
          report={report}
          onError={setError}
          visible={visible}
          connected={connected}
        />
      ))}
      <NavBar
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('bots.groups.back', 'Back')}
            onPress={dictation.back}
          />
        }
        title={anyRoomGroup?.name ?? t('bots.groups.group', 'Group')}
        titleLeading={
          faces.length > 0 ? <MobileBotFaceStack faces={faces} slot={NAV_FACES} /> : undefined
        }
        subtitle={
          workingCount > 0
            ? t('bots.groups.workingCount', '{{count}} working', { count: workingCount })
            : faces.length > 0
              ? t('bots.groups.memberCount', '{{count}} bots', { count: faces.length })
              : undefined
        }
        trailing={
          <>
            {itemsOnPhone ? (
              <NavBarButton
                icon={ListChecks}
                active={itemsOpen}
                accessibilityLabel={t('session.header.items', 'Items')}
                onPress={() => setItemsOpen(true)}
              />
            ) : null}
            <NavBarButton
              icon={Ellipsis}
              accessibilityLabel={t('bots.groups.groupActions', 'Group actions')}
              onPress={() => setMenu('actions')}
            />
          </>
        }
      />
      {anyRoomGroup?.threads?.length || threadId ? (
        <MobileBotGroupRoomBar
          group={anyRoomGroup ?? { name: '', threads: [] }}
          threadId={threadId}
          createDisabled={!connected || startingThread}
          onOpenRoom={setThreadId}
          onNewThread={() => void startThread()}
        />
      ) : null}
      <MobileNativeChatComposerMenuHost style={styles.grow}>
        <MobileBotGroupTranscript client={client} roomId={roomId} data={data} members={faces}>
          {data?.hasEarlier ? (
            <Pressable accessibilityRole="button" onPress={() => void transcript.loadEarlier()}>
              <Text style={styles.notice}>
                {t('bots.groups.loadEarlierMessages', 'Load earlier messages')}
              </Text>
            </Pressable>
          ) : null}
          {orderedMessages.map((message) => (
            <MobileBotGroupPost
              key={message.id}
              message={message}
              client={client}
              bots={bots}
              sessions={sessions}
              onStop={(botId) => void stop(botId)}
              onReply={(botId) => group && setDraft(botGroupReplyDraft(botId, draft, group, bots))}
            />
          ))}
        </MobileBotGroupTranscript>
        {group ? (
          <MobileBotGroupApprovalDock {...{ group, bots, sessions }} composer={dockComposer} />
        ) : null}
        <MobileNativeChatInputLockStatus
          lockReason="disconnected"
          waitingText=""
          hostOutage={outage}
        />
        <MobileNativeChatSendErrorBanner message={error} onDismiss={() => setError(null)} />
        <MobileBotGroupDictationScope dictation={dictation} client={client}>
          <MobileNativeChatComposer
            {...dictation.mic}
            value={draft}
            onChangeText={setDraft}
            draftScopeKey={composerDraft.key}
            sendSurfaceId={`group:${roomId}`}
            getSendCompletionGeneration={() => 0}
            getComposerEditGeneration={composerDraft.getEditGeneration}
            agent={readers.find((turn) => turn.sessionId === selectedMember?.sessionId)?.agent}
            placeholder={t(
              'bots.groups.composerPlaceholder',
              'Message the group, @ to mention a bot'
            )}
            disabled={!connected}
            onAttachImage={attachPhotos}
            attachments={[...photos.images]}
            onRemoveAttachment={photos.remove}
            isAttaching={photos.uploading}
            roomMentions={roomMentions}
            roomReplies={
              // The row's free width, so a long name truncates on the +'s line instead of wrapping.
              <View style={styles.repliesSlot}>
                <ModelPill
                  primary={t('bots.groups.repliesValue', 'Replies: {{value0}}', {
                    value0: audience
                  })}
                  warning={false}
                  accessibleName={t('bots.groups.repliesValue', 'Replies: {{value0}}', {
                    value0: audience
                  })}
                  disabled={!group || !connected}
                  onPress={() => {
                    setMenu('replies')
                    // The tap kept the field focused, so the sheet closes the keyboard itself.
                    Keyboard.dismiss()
                  }}
                />
              </View>
            }
            stop={workingCount > 0 ? { held: false, onStop: () => void stop() } : null}
            onSend={async (text) => {
              if (!group) {
                return false
              }
              composerDraft.clearForSend(text)
              const sent = photos.images
              photos.clearSent(sent.map((image) => image.id))
              try {
                const result = groupSend.interpret(
                  await groupSend.request(client, {
                    groupId,
                    revision: group.revision,
                    threadId,
                    messageId: randomV4Uuid(),
                    text,
                    ...(sent.length > 0 ? { images: sent.map((image) => image.path) } : {})
                  })
                )
                apply({ kind: 'sent', message: result.message })
                setError(null)
                return true
              } catch (error) {
                composerDraft.restoreRefused(text)
                photos.returnRefused(sent)
                setError(botFailureMessage(error) ?? String(error))
                return false
              }
            }}
          />
        </MobileBotGroupDictationScope>
      </MobileNativeChatComposerMenuHost>
      <ActionSheetModal
        visible={menu === 'actions'}
        title={group?.name}
        actions={botGroupMenuActions({
          t,
          newThread: {
            renderIcon: () => (
              <MobileBotFaceStack faces={faces} slot={20} ringColor={colors.sheetSurface} />
            ),
            disabled: !connected || startingThread,
            onPress: () => void startThread()
          },
          onManageMembers: () => setMenu('members'),
          onDelete: group && connected ? () => setMenu('delete') : null
        })}
        onClose={() => setMenu(null)}
      />
      {group ? (
        <MobileBotGroupRepliesSheet
          visible={menu === 'replies'}
          group={group}
          threadId={threadId}
          bots={bots}
          client={client}
          apply={apply}
          onError={setError}
          onClose={() => setMenu(null)}
        />
      ) : null}
      <MobileBotGroupDeleteConfirm
        client={client}
        draftHostId={hostId}
        executionHost={executionHost}
        group={menu === 'delete' ? (anyRoomGroup ?? null) : null}
        onClose={() => setMenu(null)}
        onDeleted={() => router.back()}
        onError={setError}
      />
      {itemsOnPhone ? (
        <MobileBotGroupItems
          visible={itemsOpen}
          onClose={() => setItemsOpen(false)}
          client={client}
          groupId={groupId}
          hostId={hostId}
          executionHost={executionHost}
          bots={bots}
          reads={transcript.itemReads}
          memberIds={transcript.itemMemberIds}
          online={connected}
          hostName={hostName}
          onOpenRoom={setThreadId}
        />
      ) : null}
      {menu === 'members' && group ? (
        <MobileBotGroupMembers
          key={`${group.id}:${group.revision}`}
          group={group}
          bots={bots}
          client={client}
          hostName={hostName}
          onClose={() => setMenu(null)}
          onSaved={(saved) => {
            apply({ kind: 'group', group: botGroupRoom(saved, threadId) })
            setMenu(null)
            transcript.refresh()
          }}
        />
      ) : null}
    </View>
  )
}
