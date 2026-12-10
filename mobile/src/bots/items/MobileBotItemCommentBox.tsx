// The item page's comment box, docked at the bottom: it sends with the chat composer's arrow, and a sent
// comment shows in Activity at once while it goes (one that fails stays there with Retry). Closing the
// panel keeps each item's draft, photos too, for the session. Offline, Comment waits. While the agent's
// question waits, "Replying to" names it, as on the desktop; its × sends the comment as one of its own.
// The chat's field and mic: the session's dictation lands here while the box is its target. Photos
// attach with the chat's + and thumbnails, each named [Image #N] in the words. Idle and unfocused it is
// chat's pill; in use, chat's card.
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { Pressable, Text, View, type HostInstance, type TextInputInstance } from 'react-native'
import Animated from 'react-native-reanimated'
import { WifiOff, X } from 'lucide-react-native'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { BotItem, BotItemCommentSkill } from '../../../../src/shared/bots/items/bot-items'
import type { BotItemWaitingLine } from '../../../../src/shared/bots/items/bot-item-question-answers'
import type { BotItemReplyMarkState } from '../../../../src/shared/bots/items/bot-item-reply-target'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import { SkillRefLimitError } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { sentBotItemCommentSkills } from '../../../../src/shared/bots/items/bot-item-comment-skills'
import type { BotItemHeldAnswersLimit } from '../../../../src/shared/bots/items/bot-item-held-answers'
import { MAX_SKILL_REFS } from '../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  SKILL_DISCOVER_COMPACT_CAPABILITY,
  SKILL_DISCOVER_WORKSPACE_CAPABILITY
} from '../../../../src/shared/skills/capabilities/skill-install-capability'
import { MobileNativeChatComposerSuggestions } from '../../session/native-chat/composer/menus/MobileNativeChatComposerMenu'
import { useMobileNativeChatComposerMenu } from '../../session/native-chat/composer/menus/use-mobile-native-chat-composer-menu'
import { useMobileNativeChatMentionBots } from '../../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'
import { shownDictationPreview } from '../../session/native-chat/composer/menus/mobile-native-chat-bot-mention-display'
import { useMobileNativeChatWorkspaceCatalog } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-workspace-catalog'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { ComposerSendButton } from '../../components/composer-input/ComposerSendButton'
import { InputFocusBackdrop } from '../../components/composer-input/InputFocusBackdrop'
import { MobileNativeChatComposerAttachButton } from '../../session/native-chat/composer/attachments/MobileNativeChatComposerAttachButton'
import { MobileNativeChatComposerAttachments } from '../../session/native-chat/composer/attachments/MobileNativeChatComposerAttachments'
import { composerInputStylesSheet as inputStylesSheet } from '../../components/composer-input/composer-input-styles'
import {
  COMPOSER_PILL_GAP,
  mobileNativeChatComposerStylesSheet as chatStylesSheet
} from '../../session/native-chat/composer/field/mobile-native-chat-composer-styles'
import { triggerSelection } from '../../platform/haptics/haptics'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileNativeChatComposerField } from '../../session/native-chat/composer/field/MobileNativeChatComposerField'
import { MobileNativeChatComposerPillPlaceholder } from '../../session/native-chat/composer/field/MobileNativeChatComposerPillPlaceholder'
import { useMobileNativeChatComposerCollapse } from '../../session/native-chat/composer/field/use-mobile-native-chat-composer-collapse'
import { MobileNativeChatComposerMic } from '../../session/native-chat/composer/dictation/MobileNativeChatComposerMic'
import {
  MobileNativeChatDictationLeading,
  useMobileNativeChatDictationFailed
} from '../../session/native-chat/composer/dictation/MobileNativeChatDictationLeading'
import { useMobileNativeChatComposerDictation } from '../../session/native-chat/composer/dictation/use-mobile-native-chat-composer-dictation'
import {
  useMobileComposerFocus,
  useMobileNativeChatDraftInputs
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { pressedStyle } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BotItemCommentMicContext } from './bot-item-comment-mic'
import { mobileBotItemCommentBoxStylesSheet as stylesSheet } from './MobileBotItemCommentBox.styles'
import { MobileBotItemReplyQuote } from './MobileBotItemReplyQuote'
import { useBotDraftImages } from '../core/use-bot-draft-images'
import { useMobileNativeChatFileAttachments } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'
import { nativeChatTextWithFileReferences } from '../../session/native-chat/composer/attachments/mobile-native-chat-file-attachment'
import {
  botItemCommentDraftKey,
  botItemCommentDrafts as drafts,
  writeBotItemCommentDraft,
  shownBotItemCommentDrafts as shownDrafts
} from './bot-item-comment-drafts'
import { botItemHeldAnswersLimitNotice } from './bot-item-held-answers-notice'
import { useMobileNativeChatHiddenCharacters } from '../../session/native-chat/composer/hidden-characters/use-mobile-native-chat-hidden-characters'
import { hiddenCharacterRemovalNotice } from '../../../../src/shared/text/prompt-hidden-characters'

// Skills picked into each item's draft, by the file the comment's mail names.
const pickedSkills = new Map<string, readonly BotItemCommentSkill[]>()
const NO_SKILLS: readonly BotItemCommentSkill[] = []

/** The agent's question the item waits on, and who asked it. */
export type BotItemWaitingQuestion = BotItemWaitingLine & { asker: string }

export function MobileBotItemCommentBox({
  hidden: boxHidden,
  client,
  hostKey,
  hostId,
  executionHost,
  bot,
  item,
  online,
  hostName,
  question = null,
  replyMark,
  attachTo,
  onSend,
  showToast,
  fieldRef: input
}: {
  hidden?: boolean
  client: RpcClient | null
  hostKey: string
  hostId: string
  executionHost?: ExecutionHostId
  /** The item's bot: its host's bots and folder's files list at `@` and its skills at `/`, as in its chat. */
  bot: { id: string; folderWorkspaceId: string; agent: string }
  item: BotItem
  online: boolean
  hostName: string
  /** The item's chat, which photos upload to; null when its comments take none. */
  attachTo: string | null
  /** Sends the comment, with the waiting line "Replying to" names (null once hidden): it shows in
   *  Activity until the host's read does. A limit the held answers would pass with it refuses it. */
  onSend: (
    text: string,
    paths: readonly string[],
    replyingTo: string | null,
    skills: readonly BotItemCommentSkill[]
  ) => BotItemHeldAnswersLimit | null
  showToast: (message: string) => void
  /** The agent's question waiting on the owner (what is sent is the reply). */
  question?: BotItemWaitingQuestion | null
  /** Its "Replying to" closed (×) on that question, kept with the draft as on the desktop. */
  replyMark: BotItemReplyMarkState
  /** The field, held by the page. */
  fieldRef: RefObject<TextInputInstance | null>
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const chatStyles = useThemedStyles(chatStylesSheet)
  const inputStyles = useThemedStyles(inputStylesSheet)
  const t = useMobileTranslation()
  const mic = useContext(BotItemCommentMicContext)
  const key = botItemCommentDraftKey(hostId, item.uid)
  const [text, setTextState] = useState(() => drafts.get(key) ?? '')
  const quote = question && !replyMark.hidden ? question : null
  const [error, setError] = useState<string | null>(null)
  const cancelRef = useRef<HostInstance>(null)
  const setText = useCallback(
    (next: string) => {
      setTextState(next)
      setError(null)
      writeBotItemCommentDraft(key, next)
    },
    [key]
  )
  useEffect(() => {
    shownDrafts.set(key, setText)
    // Text returned to the draft between the first render and this registration shows too.
    setTextState(drafts.get(key) ?? '')
    return () => void shownDrafts.delete(key)
  }, [key, setText])
  // A late transcript lands in this item's draft even after the box closed.
  const insertDictation = useCallback(
    (insert: (draft: string) => string) => setText(insert(drafts.get(key) ?? '')),
    [setText, key]
  )
  const boxRef = useRef<HostInstance>(null)
  const discoverWorkspaceSkills = useRouteCapability(SKILL_DISCOVER_WORKSPACE_CAPABILITY)
  const discoverCompactSkills = useRouteCapability(SKILL_DISCOVER_COMPACT_CAPABILITY)
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const imageSource = useMemo(
    () => (client ? { client, worktreeId } : undefined),
    [client, worktreeId]
  )
  const catalog = useMobileNativeChatWorkspaceCatalog(
    {
      hostId,
      client,
      worktreeId,
      agentSessionHostSupport: { discoverWorkspaceSkills, discoverCompactSkills }
    },
    bot.agent
  )
  // The chat composer's `@` bots/files and `/` skills; commands act on a chat, which a comment is not.
  const mentionBots = useMobileNativeChatMentionBots(!boxHidden, {
    client,
    hostKey,
    pairedHostId: hostId,
    executionHost,
    selfBotId: bot.id
  })
  const hidden = useMobileNativeChatHiddenCharacters(key, text)
  const menu = useMobileNativeChatComposerMenu({
    value: text,
    onChangeText: setText,
    stripFieldEdit: hidden.stripEdit,
    agent: bot.agent,
    structuredCatalog: undefined,
    skillsOnly: true,
    mentionBots,
    filePaths: catalog.nativeChatFilePaths,
    onNeedFiles: catalog.loadNativeChatFiles,
    skillDiscovery: catalog.nativeChatSkills,
    onNeedSkills: catalog.loadNativeChatSkills,
    // A scanned skill names no file chat would send; the comment's mail names the one it was found at.
    onPickSkill: (skill) => {
      const path = skill.path ?? skill.sources[0]?.skillFilePath
      if (!path) {
        return
      }
      const name = skill.token.slice(1)
      pickedSkills.set(key, [
        ...(pickedSkills.get(key) ?? NO_SKILLS).filter((held) => held.name !== name),
        { name, path }
      ])
    },
    focusField: () => input.current?.focus()
  })
  const scope = `bot-item-comment:${item.uid}`
  const { focused, fieldFocusProps } = useMobileComposerFocus(scope)
  const dictation = useMobileNativeChatComposerDictation({
    draftScopeKey: scope,
    value: text,
    insertDictation,
    placeCaret: menu.placeCaret
  })
  const photos = useBotDraftImages({
    client,
    draftKey: item.uid,
    sessionId: attachTo,
    editText: (change) => (shownDrafts.get(key) ?? setText)(change(drafts.get(key) ?? '')),
    showToast
  })
  const files = useMobileNativeChatFileAttachments({
    client,
    sessionId: attachTo,
    scopeKey: item.uid,
    enabled: attachTo !== null,
    showToast
  })
  const filesPicking = useMobileNativeChatDraftInputs(item.uid, 'pending') ?? 0
  const filesUploading = filesPicking > 0 || files.files.some((file) => !file.path)
  const micActive = mic?.micActive ?? false
  const micLive = micActive || Boolean(mic?.micStarting || mic?.micProcessing)
  const dictationFailed = useMobileNativeChatDictationFailed()
  const dictationPreview = shownDictationPreview(dictation.preview)
  // Send waits for every photo's upload, as on the desktop. A second comment queues behind one
  // still in flight: the store posts them in order.
  const canSend =
    online &&
    (text.trim().length > 0 || photos.images.length > 0 || files.files.length > 0) &&
    !photos.uploading &&
    !filesUploading &&
    !micLive
  const send = () => {
    if (canSend) {
      let skills: BotItemCommentSkill[]
      try {
        skills = sentBotItemCommentSkills(text, pickedSkills.get(key) ?? NO_SKILLS, bot.agent)
      } catch (error) {
        if (!(error instanceof SkillRefLimitError)) {
          throw error
        }
        // The phone chat's words for the same refusal.
        setError(
          t(
            'bots.items.skillLimit',
            'Message not sent. Keep at most {{limit}} selected skill files and try again.',
            { limit: MAX_SKILL_REFS }
          )
        )
        return
      }
      const limit = onSend(
        nativeChatTextWithFileReferences(
          text.trim(),
          files.files.flatMap(({ path }) => (path ? [{ path }] : []))
        ),
        photos.images.map((image) => image.path),
        quote?.id ?? null,
        skills
      )
      // Refused, the comment stays in the box, saying why.
      if (limit) {
        return setError(botItemHeldAnswersLimitNotice(t, limit))
      }
      triggerSelection()
      pickedSkills.delete(key)
      setText('')
      photos.clearSent(photos.images.map((image) => image.id))
      files.removeFiles(files.files.map((file) => file.id))
    }
  }
  const notice = !online
    ? t(
        'bots.items.comment.offline',
        '{{host}} is offline. Your comment is kept; Comment works again when it’s back.',
        { host: hostName }
      )
    : hidden.removal && hiddenCharacterRemovalNotice(hidden.removal, t)
  const hasChrome = Boolean(
    photos.images.length ||
    files.files.length ||
    micLive ||
    dictationFailed ||
    menu.rows.length ||
    quote ||
    error ||
    notice
  )
  const collapsed = !focused && menu.display.text === '' && !hasChrome
  const collapse = useMobileNativeChatComposerCollapse(collapsed)
  const placeholderText = !quote
    ? t('bots.items.comment.add', 'Add a comment…')
    : quote.replies
      ? t('bots.items.comment.reply', 'Reply in your own words')
      : t('bots.items.comment.replyTo', 'Reply to {{name}}…', { name: quote.asker })
  return (
    <View ref={boxRef} style={styles.group}>
      <MobileNativeChatComposerSuggestions
        anchorRef={boxRef}
        rows={menu.rows}
        onPick={menu.pick}
        onOpenBotChats={menu.openBotChats}
      />
      <Animated.View style={[chatStyles.bar, collapse.frame]}>
        <View
          style={[chatStyles.barContent, collapsed && chatStyles.barContentPill]}
          onLayout={collapse.onContentLayout}
        >
          <MobileNativeChatComposerAttachments
            images={photos.images}
            files={files.files}
            imageSource={imageSource}
            onRemoveImage={photos.remove}
            onRemoveFile={(id) => files.removeFiles([id])}
            numbered
          />
          {quote ? (
            <View style={styles.quote}>
              <View style={styles.quoteText}>
                <MobileBotItemReplyQuote text={quote.line} onShowQuestion={null} />
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('bots.items.comment.hideReplyingTo', 'Hide')}
                hitSlop={10}
                onPress={replyMark.hide}
                style={({ pressed }) => pressed && pressedStyle}
              >
                <X size={13} color={colors.textMuted} />
              </Pressable>
            </View>
          ) : null}
          <Animated.View
            style={[
              collapse.field,
              collapsed && !attachTo && { left: COMPOSER_PILL_GAP },
              collapse.fade
            ]}
          >
            {collapsed ? <InputFocusBackdrop inputRef={input} /> : null}
            <View>
              <MobileNativeChatComposerField
                ref={input}
                value={menu.display.text}
                skillToken={menu.skillToken}
                mentionBots={mentionBots}
                imageCount={photos.images.length}
                draftScopeKey={scope}
                dictationPreview={dictationPreview}
                onChangeText={menu.onFieldChange}
                {...fieldFocusProps}
                // Controlled only transiently right after an autocomplete insert.
                selection={menu.pendingSelection ?? undefined}
                onSelectionChange={(event) => {
                  dictation.readSelection(menu.dictationAnchor(event))
                  menu.onSelectionChange(event.nativeEvent.selection)
                }}
                onKeyboardSubmit={() => void (menu.submit() || send())}
                multiline
                textAlignVertical="top"
                accessibilityLabel={
                  collapsed ? placeholderText : t('bots.items.comment.label', 'Comment')
                }
                placeholder={collapsed ? undefined : placeholderText}
                placeholderTextColor={colors.textMuted}
                selectionColor={colors.textPrimary}
              />
              {collapsed && !dictationPreview ? (
                <MobileNativeChatComposerPillPlaceholder text={placeholderText} />
              ) : null}
            </View>
          </Animated.View>
          <View style={[inputStyles.actionRow, collapsed && chatStyles.pillActionRow]}>
            <MobileNativeChatDictationLeading
              micActive={micActive}
              micStarting={mic?.micStarting}
              micProcessing={mic?.micProcessing}
              cancelRef={cancelRef}
            >
              {attachTo ? (
                <MobileNativeChatComposerAttachButton
                  onAttachImage={() => void photos.attach()}
                  onAttachFiles={() => void files.attachFiles()}
                  structured
                  menu={menu}
                  skillsOnly
                  isAttaching={false}
                  disabled={!online}
                />
              ) : null}
            </MobileNativeChatDictationLeading>
            <View
              style={chatStyles.trailingControls}
              onLayout={(event) => collapse.onSlotWidth(event.nativeEvent.layout.width)}
            >
              {mic?.onMicPress ? (
                <MobileNativeChatComposerMic
                  {...mic}
                  targetScope={scope}
                  cancelRef={cancelRef}
                  disabled={!online}
                />
              ) : null}
              <ComposerSendButton
                onPress={send}
                canSend={canSend}
                label={t('bots.items.comment.submit', 'Comment')}
              />
            </View>
          </View>
          {error || notice ? (
            <View style={styles.notice}>
              {notice && !error && !online ? (
                <WifiOff size={12} color={colors.textSecondary} />
              ) : null}
              <Text style={[styles.noticeText, error ? styles.errorText : null]}>
                {error ?? notice}
              </Text>
            </View>
          ) : null}
        </View>
      </Animated.View>
    </View>
  )
}
