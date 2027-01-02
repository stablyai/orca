import { activeBotGroupRemoteBotCount, botGroupRoom } from '#shared/bots/groups/bot-group'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import type { ListedBotGroup } from './listed-bot-group'
import type { BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { botHomeWorktreeId, hostBotsKey } from './core/host-bots-read'
import { MobileAgentHostContext, mobileAgentHostKey } from '../agents/mobile-agent-host-context'
import { botErrorText } from './core/bot-failure-message'
import { MobileBotGroupTranscript } from './MobileBotGroupTranscript'
import { useAppActive } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import { MobileBotGroupReader, useMobileBotGroupSessions } from './MobileBotGroupReader'
import { useMemo, useRef, useState } from 'react'
import { Keyboard, View, type HostInstance } from 'react-native'
import { ChevronLeft, Ellipsis } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileSessionKeyboardLift } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { ItemsIcon } from '../components/icons/ItemsIcons'
import { KeyboardYieldingHeader } from '../components/nav-bar/KeyboardYieldingHeader'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import {
  BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY,
  BOTS_ITEMS_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { MobileBotGroupItems } from './MobileBotGroupItems'
import { MobileBotGroupStartFailures } from './MobileBotGroupStartFailures'
import { useNativeChatFontScale } from '../session/native-chat/preferences/native-chat-text-settings'
import { MobileBotGroupRepliesSheet } from './MobileBotGroupRepliesSheet'
import { MobileBotGroupApprovalDock } from './MobileBotGroupApprovalDock'
import { botGroupReplyDraft } from '#shared/bots/groups/bot-group-mentions'
import { useMobileBotGroupComposer } from './use-mobile-bot-group-composer'
import { MobileBotGroupDeleteConfirm } from './MobileBotGroupDeleteConfirm'
import { botGroupMenuActions } from './bot-group-menu-actions'
import { useMobileBotQueueFollowUps } from '../session/native-chat/preferences/use-mobile-native-chat-queue-follow-ups'
import { groupStop } from './bot-group-operations'
import { MobileBotGroupRoomBar } from './MobileBotGroupRoomBar'
import { useMobileBotGroupThreads, useStartBotGroupThread } from './use-closed-bot-group-threads'
import { MobileBotFaceStack } from './avatars/MobileBotFaceStack'
import { botGroupNavFaces } from './bot-group-nav-faces'
import { MobileBotGroupRoomWait } from './MobileBotGroupRoomWait'
import { useBotGroupRoomFaces } from './use-bot-group-room-faces'
import type { PendingBotGroupPost } from './bot-group-pending-posts'
import { useMobileBotGroupRead } from './use-mobile-bot-group-read'
import { useMobileBotGroupTranscript } from './use-mobile-bot-group-transcript'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { MobileBotGroupMembers } from './MobileBotGroupMembers'
import { useMobileBotGroupFileOpener } from './use-mobile-bot-group-file-opener'
import { MobileBotGroupPost } from './MobileBotGroupPost'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ModelPill } from '../session/native-chat/input/session-options/MobileNativeChatSessionOptionRows'
import { MobileNativeChatComposer } from '../session/native-chat/composer/MobileNativeChatComposer'
import { MobileNativeChatRidingColumn } from '../session/native-chat/composer/menus/MobileNativeChatRidingColumn'
import { structuredAgentSessionHostSupport } from '../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useCalmOnline } from '../transport/connection/calm-connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useMobileBotGroupDraft } from './use-mobile-bot-group-draft'
import { useMobileBotGroupRoomError, useMobileBotGroupSend } from './use-mobile-bot-group-send'
import { MobileNativeChatStateProvider } from '../session/native-chat/status/MobileNativeChatStateProvider'
import { MobileNativeChatComposerNotices } from '../session/native-chat/status/MobileNativeChatComposerNotices'
import type { MobileNativeChatHostOutage } from '../session/native-chat/status/mobile-native-chat-host-outage'
import {
  MobileBotGroupDictationScope,
  useMobileBotGroupDictation
} from './use-mobile-bot-group-dictation'
import { useThemedStyles } from '../theme/themed-styles'

// Outside the room: a `?.` or `??` inside its try block makes React Compiler skip the whole room.
function stopRefusalText(refused: { refusal?: { message: string } }, t: Translate): string {
  return (
    refused.refusal?.message ??
    t('bots.groups.stopCouldNotBeConfirmed', 'Stop could not be confirmed.')
  )
}

/** A post the room doesn't list yet, at the end where it will be. */
function unlistedRow(
  post: PendingBotGroupPost,
  groupId: string,
  threadId: string | undefined
): BotGroupRoomRow {
  return {
    id: post.id,
    groupId,
    threadId,
    sequence: Number.MAX_SAFE_INTEGER,
    author: { kind: 'owner' },
    text: post.text,
    images: post.images.map(({ path }) => ({ path, name: getRuntimePathBasename(path), bytes: 0 })),
    createdAt: post.createdAt,
    turns: []
  }
}

export function MobileBotGroupRoom({
  client,
  pairedHostClient = client,
  place,
  initialThreadId,
  visible = true,
  connected = true,
  waitingForHost,
  outage = null,
  hostName,
  listed
}: {
  client: RpcClient
  pairedHostClient?: RpcClient
  place: BotGroupRoomPlace
  /** The thread a dictation's pill reopens. */
  initialThreadId?: string
  visible?: boolean
  connected?: boolean
  waitingForHost: boolean
  outage?: MobileNativeChatHostOutage | null
  /** The computer the group runs on, for "Studio Mac is offline." */
  hostName: string
  /** The group as the list it was opened from shows it. */
  listed: ListedBotGroup | null
}) {
  const { groupId, pairedHostId: hostId, executionHost } = place
  const styles = useThemedStyles(groupStylesSheet)
  const noticeScale = useNativeChatFontScale()
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const columnRef = useRef<HostInstance>(null)
  // The page draws under the keyboard, so the composer rises by what it covers, as a chat's does.
  const keyboardLift = useMobileSessionKeyboardLift(insets.bottom, columnRef)
  const { hostCapabilities } = useHostProtocolGates()
  const support = useMemo(
    () => structuredAgentSessionHostSupport(hostCapabilities ?? []),
    [hostCapabilities]
  )
  // The original room, or one of the group's threads.
  const threads = useMobileBotGroupThreads(hostId, groupId, executionHost, initialThreadId)
  const roomId = threads.threadId ?? groupId
  const composerDraft = useMobileBotGroupDraft(hostId, groupId, roomId, executionHost)
  const { text: draft, edit: setDraft } = composerDraft
  const roomError = useMobileBotGroupRoomError(roomId)
  const { setError } = roomError
  const [menu, setMenu] = useState<'actions' | 'members' | 'replies' | 'delete' | null>(null)
  const { startThread, startingThread } = useStartBotGroupThread(
    client,
    groupId,
    threads.openRoom,
    setError
  )
  const steady = useCalmOnline(connected, client)
  const [itemsOpen, setItemsOpen] = useState(false)
  const itemsOnPhone = useRouteCapability(BOTS_ITEMS_RUNTIME_CAPABILITY)
  const takesPhotos = useRouteCapability(BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY)
  const { loaded, working, prompts, startFailures, report, updates } = useMobileBotGroupSessions()
  const [shownPromptId, setShownPromptId] = useState<string | null>(null)
  const [endMark, setEndMark] = useState<HostInstance | null>(null)
  // Back in the app, the room is read again before its posts count as seen.
  const inFront = useAppActive() && visible && connected
  const transcript = useMobileBotGroupTranscript(
    client,
    place,
    threads.threadId,
    inFront,
    roomError.setTranscriptReadError
  )
  const { data, apply, bots, readers, loadEarlier, timeline } = transcript
  // The list's copy stands in until a room has been read.
  const anyRoomGroup = transcript.group ?? listed?.group
  const homeId = anyRoomGroup && botHomeWorktreeId(anyRoomGroup)
  const roomShown = inFront && transcript.loaded && !itemsOpen
  useMobileBotGroupRead(client, homeId, data?.messages, roomShown)
  // Until every member has loaded, the request shown can give way to an earlier member's.
  const allLoaded = readers.every((turn) => loaded.has(turn.sessionId))
  // Null until the paired desktop reports it, so the execution host applies its own.
  const followUps = useMobileBotQueueFollowUps(executionHost ? pairedHostClient : null, visible)
  const botFolderById = useMemo(
    () => new Map(bots.map((bot) => [bot.id, bot.folderWorkspaceId] as const)),
    [bots]
  )
  const openFile = useMobileBotGroupFileOpener({
    bots,
    client,
    place,
    roomId,
    active: visible && connected && !itemsOpen,
    onError: setError
  })
  const group = data?.group
  const faces = useBotGroupRoomFaces({
    room: group,
    group: anyRoomGroup,
    threadId: threads.threadId,
    bots,
    botsRead: transcript.botsRead,
    listed
  })
  const { recipientId, roomMentions, audience, photos, attachPhotos, imageSource } =
    useMobileBotGroupComposer(group, bots, composerDraft, client, takesPhotos, setError)
  const posting = useMobileBotGroupSend({
    client,
    group,
    threadId: threads.threadId,
    followUps,
    draft: composerDraft,
    photos,
    messages: data?.messages,
    apply,
    setError: roomError.setPostError,
    clearError: roomError.clearPostError
  })
  const { pending, pendingActions } = posting
  const rows = useMemo(
    () => [...timeline, ...pending.map((post) => unlistedRow(post, groupId, threads.threadId))],
    [timeline, pending, groupId, threads.threadId]
  )
  const dictation = useMobileBotGroupDictation({
    client,
    connected,
    hostId,
    executionHost,
    groupId,
    threadId: threads.threadId,
    title: anyRoomGroup?.name ?? '',
    draft: composerDraft,
    deferSetupSheet: itemsOpen
  })
  const composer = {
    draftKey: composerDraft.key,
    photos: { images: photos.images, uploading: photos.uploading },
    mic: dictation.mic
  }
  const selectedMember = group?.members.find((member) => member.botId === recipientId)
  const stop = async (botId?: string) => {
    try {
      const result = groupStop.interpret(
        await groupStop.request(client, { groupId, botId, threadId: threads.threadId })
      )
      const refused = result.results.find((result) => !result.ok)
      if (refused) {
        setError(stopRefusalText(refused, t))
      }
    } catch (error) {
      setError(botErrorText(error))
    }
  }
  const stopBot = (botId: string) => void stop(botId)
  const replyToBot = (botId: string) => {
    if (group) {
      setDraft((current) => botGroupReplyDraft(botId, current, group, bots))
    }
  }
  const remoteCount = useMemo(
    () => activeBotGroupRemoteBotCount(data?.messages, data?.recentFromSequence),
    [data?.messages, data?.recentFromSequence]
  )
  const workingCount =
    (group?.members.filter((member) => working.has(member.sessionId)).length ?? 0) + remoteCount
  const repliesLabel = t('bots.groups.repliesValue', 'Replies: {{value0}}', { value0: audience })
  const agentHost = mobileAgentHostKey(hostId, executionHost)
  return (
    <MobileAgentHostContext.Provider value={agentHost}>
      <View style={[styles.screen, { paddingTop: insets.top }]}>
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
            shownPromptId={allLoaded ? shownPromptId : null}
            endMark={endMark}
            connected={connected}
          />
        ))}
        <KeyboardYieldingHeader column={columnRef}>
          <NavBar
            leading={
              <NavBarButton
                icon={ChevronLeft}
                accessibilityLabel={t('bots.groups.back', 'Back')}
                onPress={dictation.back}
              />
            }
            title={anyRoomGroup?.name ?? t('bots.groups.group', 'Group')}
            {...botGroupNavFaces(faces, workingCount, t)}
            trailing={
              <>
                {itemsOnPhone ? (
                  <NavBarButton
                    icon={ItemsIcon}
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
          {anyRoomGroup?.threads?.length || threads.threadId ? (
            <MobileBotGroupRoomBar
              group={anyRoomGroup ?? { name: '', threads: [] }}
              threads={threads}
              createDisabled={!steady || startingThread}
              onNewThread={() => void startThread()}
            />
          ) : null}
        </KeyboardYieldingHeader>
        <MobileNativeChatRidingColumn
          columnRef={columnRef}
          keyboardLift={keyboardLift}
          floor={insets.bottom}
        >
          {data ? (
            <MobileBotGroupTranscript
              client={client}
              roomId={roomId}
              data={data}
              members={faces}
              empty={rows.length === 0}
              sentId={posting.sentId}
              earlierPhase={transcript.earlierPhase}
              onLoadEarlier={loadEarlier}
              endRef={setEndMark}
            >
              {(fontScale, jump) =>
                rows.map((message) => (
                  <MobileBotGroupPost
                    key={message.id}
                    message={message}
                    pending={pending.find((post) => post.id === message.id)}
                    pendingActions={pendingActions}
                    waitsFor={connected ? null : hostName}
                    client={client}
                    hostKey={hostBotsKey(hostId, executionHost)}
                    visible={visible && connected}
                    botFolderById={botFolderById}
                    updates={updates}
                    fontScale={fontScale}
                    faces={faces}
                    jump={jump}
                    onStop={stopBot}
                    onReply={replyToBot}
                    onOpenFile={openFile}
                  />
                ))
              }
            </MobileBotGroupTranscript>
          ) : (
            <MobileBotGroupRoomWait
              {...{ outage, hostName, failure: transcript.failure }}
              onRetry={transcript.retry}
            />
          )}
          {group ? (
            <MobileBotGroupApprovalDock
              {...{ group, bots, sessions: prompts, composer, keyboardLift }}
              floor={insets.bottom}
              onShownSession={setShownPromptId}
            />
          ) : null}
          {data ? (
            <MobileBotGroupStartFailures
              members={readers.map(({ sessionId, agent }) => ({
                sessionId,
                agent,
                name: bots.find(
                  (bot) =>
                    bot.id ===
                    group?.members.find((member) => member.sessionId === sessionId)?.botId
                )?.name
              }))}
              failures={startFailures}
              fontScale={noticeScale}
            />
          ) : null}
          <MobileNativeChatStateProvider
            lockReason="disconnected"
            hostOutage={(itemsOpen && itemsOnPhone) || !data ? null : outage}
            error={roomError.message}
          >
            <MobileNativeChatComposerNotices onDismissError={() => setError(null)} />
          </MobileNativeChatStateProvider>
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
              disabled={!steady}
              onAttachImage={attachPhotos}
              {...{ attachments: [...photos.images], imageSource }}
              onRemoveAttachment={photos.remove}
              isAttaching={photos.uploading}
              roomMentions={roomMentions}
              roomReplies={
                // The row's free width, so a long name truncates on the +'s line instead of wrapping.
                <View style={styles.repliesSlot}>
                  <ModelPill
                    primary={repliesLabel}
                    warning={false}
                    accessibleName={repliesLabel}
                    disabled={!group || !steady}
                    onPress={() => {
                      setMenu('replies')
                      // The tap kept the field focused, so the sheet closes the keyboard itself.
                      Keyboard.dismiss()
                    }}
                  />
                </View>
              }
              stop={workingCount > 0 ? { held: false, onStop: () => void stop() } : null}
              onSend={posting.send}
            />
          </MobileBotGroupDictationScope>
        </MobileNativeChatRidingColumn>
        <ActionSheetModal
          visible={menu === 'actions'}
          title={group?.name}
          actions={botGroupMenuActions({
            t,
            newThread: {
              renderIcon: () => (
                <MobileBotFaceStack faces={faces} slot={20} ringColor={colors.sheetSurface} />
              ),
              disabled: !steady || startingThread,
              onPress: () => void startThread()
            },
            closeThread: threads.threadId
              ? () => threads.closeThread(threads.threadId!)
              : undefined,
            onManageMembers: () => setMenu('members'),
            onDelete: group && steady ? () => setMenu('delete') : null
          })}
          onClose={() => setMenu(null)}
        />
        {group ? (
          <MobileBotGroupRepliesSheet
            visible={menu === 'replies'}
            group={group}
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
            waitingForHost={waitingForHost}
            outage={outage}
            hostName={hostName}
            onOpenRoom={threads.openRoom}
            dictation={dictation}
          />
        ) : null}
        {menu === 'members' && group ? (
          <MobileBotGroupMembers
            place={place}
            key={group.id}
            group={group}
            bots={bots}
            client={client}
            hostName={hostName}
            onClose={() => setMenu(null)}
            onSaved={(saved) => {
              apply({ kind: 'group', group: botGroupRoom(saved, threads.threadId) })
              setMenu(null)
              transcript.refresh()
            }}
          />
        ) : null}
      </View>
    </MobileAgentHostContext.Provider>
  )
}
