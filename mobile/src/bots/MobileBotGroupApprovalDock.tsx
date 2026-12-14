import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { MobileNativeChatPermission } from '../session/native-chat/input/prompts/MobileNativeChatPermission'
import { MobileNativeChatQuestion } from '../session/native-chat/input/prompts/MobileNativeChatQuestion'
import { MobileNativeChatPromptStrip } from '../session/native-chat/input/prompts/MobileNativeChatPromptStrip'
import { useMobileNativeChatWorkerApprovalSlot } from '../session/native-chat/input/prompts/MobileNativeChatWorkerApproval'
import { useMobileComposerFocused } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useMobileNativeChatDraftHasText } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import {
  activeMobileNativeChatPrompt,
  useMobilePromptTypingDeferral
} from '../session/native-chat/input/prompts/use-mobile-prompt-typing-deferral'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import type { PhoneBot } from './host-bots-operations'
import type { MobileBotGroupSession } from './MobileBotGroupTurns'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { useThemedStyles } from '../theme/themed-styles'

/** The room's waiting permission or question, one member's at a time, as the desktop's approval dock;
 *  "· N pending" opens the others. */
export function MobileBotGroupApprovalDock({
  group,
  bots,
  sessions,
  composer,
  connected = true
}: {
  group: Pick<BotGroup, 'members'>
  bots: readonly Pick<PhoneBot, 'id' | 'name'>[]
  connected?: boolean
  sessions: ReadonlyMap<
    string,
    Pick<
      MobileBotGroupSession,
      | 'permission'
      | 'question'
      | 'respondPermission'
      | 'respondQuestion'
      | 'cancelPrompt'
      | 'workerApprovals'
    >
  >
  composer?: {
    draftKey: string | null
    photos: { images: readonly unknown[]; uploading: boolean }
    mic: { micActive?: boolean; micStarting?: boolean; micProcessing?: boolean }
  }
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
  const activePrompt = activeMobileNativeChatPrompt({
    surfaceId: requestMember?.sessionId,
    permission: request?.permission,
    question: request?.question
  })
  const typingDeferral = useMobilePromptTypingDeferral(
    activePrompt?.id ?? null,
    composerFocused || composerHasDraft || composerBusy
  )
  const workerSources = group.members.flatMap(({ sessionId }) => {
    const source = sessions.get(sessionId)?.workerApprovals
    return source ? [source] : []
  })
  const open = workerSources
    .flatMap((source) => source.open)
    .sort((a, b) => (a.askedAt ?? a.at).localeCompare(b.askedAt ?? b.at))
  const worker = useMobileNativeChatWorkerApprovalSlot(
    connected
      ? {
          open,
          receipts: [],
          answer: (entry, decision) =>
            workerSources.find((source) => source.open.includes(entry))?.answer(entry, decision) ??
            Promise.resolve(false)
        }
      : undefined,
    Boolean(request),
    undefined,
    composerFocused || composerHasDraft || composerBusy
  )
  if (!request || !requestMember) {
    return worker.strip ? <MobileNativeChatPromptStrip prompt={worker.strip} /> : worker.card
  }
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('bots.groups.pendingRequests', 'Pending requests')}
        onPress={() => setListing(true)}
      >
        <Text style={styles.notice}>
          {bots.find((bot) => bot.id === requestMember.botId)?.name}{' '}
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
          key={`${requestMember.sessionId}:${JSON.stringify({ ...request.permission, options: undefined })}`}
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
    </View>
  )
}
