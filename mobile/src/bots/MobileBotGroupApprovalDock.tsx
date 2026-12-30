import { useEffect, useState } from 'react'
import { Keyboard, Platform, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { RisenSheetRows } from '../components/bottom-drawer/second-tap-guard'
import { MovingRows, useDockRoom } from '../components/list/moving-rows'
import { MobileNativeChatPermission } from '../session/native-chat/input/prompts/MobileNativeChatPermission'
import { MobileNativeChatQuestion } from '../session/native-chat/input/prompts/MobileNativeChatQuestion'
import { mobileChatPermissionKey } from '../session/native-chat/input/prompts/mobile-native-chat-permission'
import { MobileNativeChatPromptCardSlot } from '../session/native-chat/input/prompts/MobileNativeChatPromptCardSlot'
import { MobileNativeChatPromptStrip } from '../session/native-chat/input/prompts/MobileNativeChatPromptStrip'
import { useMobileComposerFocused } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useMobileNativeChatDraftHasText } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import {
  activeMobileNativeChatPrompt,
  useMobilePromptTypingDeferral
} from '../session/native-chat/input/prompts/use-mobile-prompt-typing-deferral'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import type { PhoneBot } from './core/host-bots-operations'
import type { MobileBotGroupSession } from './MobileBotGroupReader'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { useKeyboardOcclusion } from '../platform/keyboard/keyboard-occlusion'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'
import { pressedStyle } from '../theme/mobile-theme'
import { useThemedStyles } from '../theme/themed-styles'

// Above the keyboard, less than this leaves a card no room over the message box.
const MIN_CARD_ROOM = 300

/** Its own card per request, so the next bot's can't take a tap meant for this one; a question keeps
 *  its card, and its picks, through a re-read. */
function requestCardKey(
  sessionId: string,
  permission: unknown,
  prompt: { id: string } | null
): string {
  return `${sessionId}:${permission ? prompt?.id : 'question'}`
}

/** The room's waiting permission or question, one member's at a time, as the desktop's approval dock;
 *  "· N pending" opens the others. */
export function MobileBotGroupApprovalDock({
  group,
  bots,
  sessions,
  composer,
  onShownSession
}: {
  group: Pick<BotGroup, 'members'>
  bots: readonly Pick<PhoneBot, 'id' | 'name'>[]
  sessions: ReadonlyMap<
    string,
    Pick<
      MobileBotGroupSession,
      'permission' | 'question' | 'respondPermission' | 'respondQuestion' | 'cancelPrompt'
    >
  >
  composer?: {
    draftKey: string | null
    photos: { images: readonly unknown[]; uploading: boolean }
    mic: { micActive?: boolean; micStarting?: boolean; micProcessing?: boolean }
  }
  onShownSession?: (sessionId: string | null) => void
}) {
  const styles = useThemedStyles(groupStylesSheet)
  const t = useMobileTranslation()
  const [approvalBot, setApprovalBot] = useState<string | null>(null)
  const [listing, setListing] = useState(false)
  const draftKey = composer?.draftKey ?? null
  const composerFocused = useMobileComposerFocused(draftKey)
  const composerHasDraft = useMobileNativeChatDraftHasText(draftKey)
  const composerBusy = Boolean(
    composer?.photos.images.length ||
    composer?.photos.uploading ||
    composer?.mic.micActive ||
    composer?.mic.micStarting ||
    composer?.mic.micProcessing
  )
  const waiting = group.members.filter((member) => {
    const session = sessions.get(member.sessionId)
    return session?.permission || session?.question
  })
  const requestMember = waiting.find((member) => member.botId === approvalBot) ?? waiting[0]
  const request = requestMember && sessions.get(requestMember.sessionId)
  const shownId = request ? requestMember.sessionId : null
  useEffect(() => {
    onShownSession?.(shownId)
    return () => onShownSession?.(null)
  }, [onShownSession, shownId])
  const activePrompt = activeMobileNativeChatPrompt({
    surfaceId: requestMember?.sessionId,
    permission: request?.permission,
    question: request?.question
  })
  const typingDeferral = useMobilePromptTypingDeferral(
    activePrompt?.id ?? null,
    composerFocused || composerHasDraft || composerBusy
  )
  const keyboardHeight = useKeyboardOcclusion()
  const keyboardOpen = keyboardHeight > 0
  const { width, height } = useWindowDimensions()
  const keepFocusRef = useKeyboardPersistingTaps('always')
  // As in the chat, a typed answer may take the whole conversation area.
  const answering = keyboardOpen && !composerFocused && !request?.permission
  const { room, probe } = useDockRoom(answering ? 1 : 0.6)
  // In a browser, useWindowDimensions already leaves the keyboard out; innerHeight still counts it.
  const windowHeight = Platform.OS === 'web' ? window.innerHeight : height
  const folded =
    composerFocused &&
    keyboardOpen &&
    width > windowHeight &&
    windowHeight - keyboardHeight < MIN_CARD_ROOM
  const botName = bots.find((bot) => bot.id === requestMember?.botId)?.name
  // Folding only hides the card, so picks, a typed answer and a pending send stay.
  const card = request && requestMember && (
    <RisenSheetRows
      key={requestCardKey(requestMember.sessionId, request.permission, activePrompt)}
      style={styles.dockCard}
    >
      {/* The dock below caps it. */}
      <MobileNativeChatPromptCardSlot collapsed={folded} answering>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('bots.groups.pendingRequests', 'Pending requests')}
          style={({ pressed }) => [styles.waitingLine, pressed && pressedStyle]}
          onPress={() => setListing(true)}
        >
          <Text numberOfLines={1} style={[styles.label, styles.waitingName]}>
            {botName}
          </Text>
          <Text style={[styles.label, styles.waitingStatus]}>
            {' '}
            {t('bots.groups.needsYou', '· Needs you')}
            {waiting.length > 1
              ? t('bots.groups.valuePending', ' · {{value0}} pending', {
                  value0: waiting.length
                })
              : ''}
          </Text>
        </Pressable>
        {typingDeferral.deferred && activePrompt ? (
          <MobileNativeChatPromptStrip
            prompt={{ title: activePrompt.title, expand: typingDeferral.expand }}
          />
        ) : request.permission ? (
          <MobileNativeChatPermission
            // One card per occurrence, as in the chat, so an accepted answer's hold ends with its prompt.
            key={`${requestMember.sessionId}:${mobileChatPermissionKey(request.permission)}`}
            permission={request.permission}
            onRespond={request.respondPermission}
            onCancel={request.cancelPrompt}
          />
        ) : request.question ? (
          <MobileNativeChatQuestion
            // Another member's question starts with its own answers, not the last one's.
            key={requestMember.sessionId}
            question={request.question}
            onAnswer={request.respondQuestion}
            onCancel={request.cancelPrompt}
          />
        ) : null}
      </MobileNativeChatPromptCardSlot>
    </RisenSheetRows>
  )
  return (
    <>
      {probe}
      {folded && activePrompt ? (
        // A tap that blurred the message box first would unfold the card before the press lands.
        <View ref={keepFocusRef}>
          <MobileNativeChatPromptStrip
            prompt={{
              title: [botName, activePrompt.title].filter(Boolean).join(' · '),
              expand: () => {
                typingDeferral.expand()
                Keyboard.dismiss()
              }
            }}
          />
        </View>
      ) : null}
      <View testID="group-approval-dock" style={[styles.dock, answering && styles.dockAnswering]}>
        <MovingRows room={room}>
          {card ? (
            <View key="card" style={styles.dockCard}>
              {card}
            </View>
          ) : null}
        </MovingRows>
      </View>
      <ActionSheetModal
        visible={listing}
        title={t('bots.groups.pendingRequests', 'Pending requests')}
        actions={waiting.map((member) => ({
          label: bots.find((bot) => bot.id === member.botId)?.name ?? 'Bot',
          onPress: () => {
            setApprovalBot(member.botId)
            const picked = sessions.get(member.sessionId)
            const next = activeMobileNativeChatPrompt({
              surfaceId: member.sessionId,
              permission: picked?.permission,
              question: picked?.question
            })
            if (next) {
              typingDeferral.expandPrompt(next.id)
            }
          }
        }))}
        onClose={() => setListing(false)}
      />
    </>
  )
}
