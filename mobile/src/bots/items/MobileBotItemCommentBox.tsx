// The item page's comment box, docked at the bottom: it sends with the chat composer's arrow, and a sent
// comment shows in Activity at once while it goes (one that fails stays there with Retry). Closing the
// panel keeps each item's draft, photos too, for the session. Offline, Comment waits. While the agent's
// question waits, "Replying to" names it, as on the desktop; its × sends the comment as one of its own.
// The chat's field and mic: the session's dictation lands here while the box is its target. Photos
// attach with the chat's + and thumbnails, each named [Image #N] in the words. Idle it is a 44 pt pill, one
// line between + and Send; in use, a card whose field takes its width above them (MobileBotItemCommentBoxRow).
import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { Pressable, Text, View, type HostInstance, type TextInputInstance } from 'react-native'
import { WifiOff, X } from 'lucide-react-native'
import type { BotItem, BotItemCommentSkill } from '../../../../src/shared/bots/bot-items'
import type { BotItemWaitingLine } from '../../../../src/shared/bots/bot-item-question-answers'
import type { BotItemReplyMarkState } from '../../../../src/shared/bots/bot-item-reply-target'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import { SkillRefLimitError } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { sentBotItemCommentSkills } from '../../../../src/shared/bots/bot-item-comment-skills'
import type { BotItemHeldAnswersLimit } from '../../../../src/shared/bots/bot-item-held-answers'
import { MAX_SKILL_REFS } from '../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  SKILL_DISCOVER_COMPACT_CAPABILITY,
  SKILL_DISCOVER_WORKSPACE_CAPABILITY
} from '../../../../src/shared/skills/capabilities/skill-install-capability'
import { MobileNativeChatComposerSuggestions } from '../../session/native-chat/composer/menus/MobileNativeChatComposerMenu'
import { useMobileNativeChatComposerMenu } from '../../session/native-chat/composer/menus/use-mobile-native-chat-composer-menu'
import { shownDictationPreview } from '../../session/native-chat/composer/menus/mobile-native-chat-bot-mention-display'
import { useMobileNativeChatWorkspaceCatalog } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-workspace-catalog'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { ComposerSendButton } from '../../components/composer-input/ComposerSendButton'
import { MobileNativeChatComposerAttachButton } from '../../session/native-chat/composer/attachments/MobileNativeChatComposerAttachButton'
import { MobileNativeChatComposerAttachments } from '../../session/native-chat/composer/attachments/MobileNativeChatComposerAttachments'
import { MESSAGE_MAX_HEIGHT } from '../../components/composer-input/composer-input-styles'
import { COMPOSER_PILL_GAP } from '../../session/native-chat/composer/field/mobile-native-chat-composer-styles'
import { triggerSelection } from '../../platform/haptics/haptics'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileNativeChatComposerField } from '../../session/native-chat/composer/field/MobileNativeChatComposerField'
import { MobileNativeChatComposerMic } from '../../session/native-chat/composer/dictation/MobileNativeChatComposerMic'
import { MobileNativeChatDictationLeading } from '../../session/native-chat/composer/dictation/MobileNativeChatDictationLeading'
import { useMobileNativeChatComposerDictation } from '../../session/native-chat/composer/dictation/use-mobile-native-chat-composer-dictation'
import {
  useMobileComposerFocus,
  useMobileNativeChatDraftInputs
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BotItemCommentMicContext } from './bot-item-comment-mic'
import { MobileBotItemReplyQuote } from './MobileBotItemReplyQuote'
import {
  MobileBotItemCommentBoxRow,
  MobileBotItemCommentBoxSlot
} from './MobileBotItemCommentBoxRow'
import {
  clearCompactTextHeight,
  isCommentBoxExpanded,
  ZERO_COMPACT_TEXT_MEASUREMENT
} from './bot-item-comment-box-expansion'
import { useBotDraftImages } from '../use-bot-draft-images'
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
  client,
  hostId,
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
  client: RpcClient | null
  hostId: string
  /** The item's bot: its folder's files list at `@` and its skills at `/`, as in its chat. */
  bot: { folderWorkspaceId: string; agent: string }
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
  const t = useMobileTranslation()
  const mic = useContext(BotItemCommentMicContext)
  const key = botItemCommentDraftKey(hostId, item.uid)
  const [text, setTextState] = useState(() => drafts.get(key) ?? '')
  const quote = question && !replyMark.hidden ? question : null
  const [error, setError] = useState<string | null>(null)
  const cancelRef = useRef<HostInstance>(null)
  const { uid } = item
  const [compactMeasure, setCompactMeasure] = useState(ZERO_COMPACT_TEXT_MEASUREMENT)
  const setText = useCallback(
    (next: string) => {
      setTextState(next)
      setError(null)
      writeBotItemCommentDraft(key, next)
      if (next === '') {
        setCompactMeasure(clearCompactTextHeight)
      }
    },
    [key]
  )
  useEffect(() => {
    shownDrafts.set(key, setText)
    // Text returned to the draft between the first render and this registration shows too.
    setTextState(drafts.get(key) ?? '')
    return () => {
      shownDrafts.delete(key)
    }
  }, [key, setText])
  // A late transcript lands in this item's draft even after the box closed.
  const insertDictation = useCallback(
    (insert: (draft: string) => string) => setText(insert(drafts.get(key) ?? '')),
    [setText, key]
  )
  const boxRef = useRef<HostInstance>(null)
  const catalog = useMobileNativeChatWorkspaceCatalog(
    {
      hostId,
      client,
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      agentSessionHostSupport: {
        discoverWorkspaceSkills: useRouteCapability(SKILL_DISCOVER_WORKSPACE_CAPABILITY),
        discoverCompactSkills: useRouteCapability(SKILL_DISCOVER_COMPACT_CAPABILITY)
      }
    },
    bot.agent
  )
  // The chat composer's `@` files and `/` skills; commands act on a chat, which a comment is not.
  const hidden = useMobileNativeChatHiddenCharacters(key, text)
  const menu = useMobileNativeChatComposerMenu({
    value: text,
    onChangeText: setText,
    stripFieldEdit: hidden.stripEdit,
    agent: bot.agent,
    structuredCatalog: undefined,
    skillsOnly: true,
    filePaths: catalog.nativeChatFilePaths,
    onNeedFiles: catalog.loadNativeChatFiles,
    skillDiscovery: catalog.nativeChatSkills,
    onNeedSkills: catalog.loadNativeChatSkills,
    // A scanned skill names no file chat would send; the comment's mail names the one it was found at.
    onPickSkill: (skill) => {
      const path = skill.path ?? skill.sources[0]?.skillFilePath
      const name = skill.token.slice(1)
      if (path) {
        const kept = (pickedSkills.get(key) ?? NO_SKILLS).filter((held) => held.name !== name)
        pickedSkills.set(key, [...kept, { name, path }])
      }
    },
    focusField: () => input.current?.focus()
  })
  const placeCaret = menu.placeCaret
  const scope = `bot-item-comment:${uid}`
  const { fieldFocusProps } = useMobileComposerFocus(scope)
  const dictation = useMobileNativeChatComposerDictation({
    draftScopeKey: scope,
    value: text,
    insertDictation,
    placeCaret
  })
  const photos = useBotDraftImages({
    client,
    draftKey: uid,
    sessionId: attachTo,
    editText: (change) => (shownDrafts.get(key) ?? setText)(change(drafts.get(key) ?? '')),
    showToast
  })
  const files = useMobileNativeChatFileAttachments({
    client,
    sessionId: attachTo,
    scopeKey: key,
    enabled: attachTo !== null,
    showToast
  })
  const filesPicking = useMobileNativeChatDraftInputs(key, 'pending') ?? 0
  const filesUploading = filesPicking > 0 || files.files.some((file) => !file.path)
  const micActive = mic?.micActive ?? false
  const micLive = micActive || Boolean(mic?.micStarting || mic?.micProcessing)
  const displayedText = menu.display.text
  const forceOpen = photos.images.length > 0 || files.files.length > 0 || micLive
  const open = isCommentBoxExpanded({ forceOpen, text: displayedText, ...compactMeasure })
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
        setError(botItemHeldAnswersLimitNotice(t, limit))
        return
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
  // Only the bare line is a pill: anything above or below it makes the box a card.
  const pill = !open && !quote && !error && !notice
  return (
    <View ref={boxRef} style={[styles.box, pill ? styles.pill : styles.card]}>
      <MobileNativeChatComposerSuggestions anchorRef={boxRef} rows={menu.rows} onPick={menu.pick} />
      <MobileNativeChatComposerAttachments
        images={photos.images}
        files={files.files}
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
      <MobileBotItemCommentBoxRow
        open={open}
        inputRef={input}
        text={displayedText}
        onCompactMeasure={setCompactMeasure}
        field={
          <MobileNativeChatComposerField
            ref={input}
            value={displayedText}
            skillToken={menu.skillToken}
            dictationPreview={shownDictationPreview(dictation.preview)}
            maxHeight={MESSAGE_MAX_HEIGHT}
            onChangeText={menu.onFieldChange}
            {...fieldFocusProps}
            // Controlled only transiently right after an autocomplete insert.
            selection={menu.pendingSelection ?? undefined}
            onSelectionChange={(event) => {
              dictation.readSelection(menu.dictationAnchor(event))
              menu.onSelectionChange(event.nativeEvent.selection)
            }}
            onKeyboardSubmit={() => {
              const first = menu.rows[0]
              if (first) {
                menu.pick(first)
              } else {
                send()
              }
            }}
            multiline
            accessibilityLabel={t('bots.items.comment.label', 'Comment')}
            placeholder={
              !quote
                ? t('bots.items.comment.add', 'Add a comment…')
                : quote.replies
                  ? t('bots.items.comment.reply', 'Reply in your own words')
                  : t('bots.items.comment.replyTo', 'Reply to {{name}}…', { name: quote.asker })
            }
            placeholderTextColor={colors.textMuted}
            selectionColor={colors.textPrimary}
          />
        }
        lead={
          attachTo ? (
            <MobileBotItemCommentBoxSlot>
              <MobileNativeChatComposerAttachButton
                onAttachImage={() => void photos.attach()}
                onAttachFiles={() => void files.attachFiles()}
                structured
                menu={menu}
                skillsOnly
                isAttaching={false}
                disabled={!online}
              />
            </MobileBotItemCommentBoxSlot>
          ) : null
        }
        trail={
          <>
            {mic?.onMicPress ? (
              <MobileBotItemCommentBoxSlot>
                <MobileNativeChatComposerMic
                  {...mic}
                  targetScope={scope}
                  cancelRef={cancelRef}
                  disabled={!online}
                />
              </MobileBotItemCommentBoxSlot>
            ) : null}
            <ComposerSendButton
              onPress={send}
              canSend={canSend}
              label={t('bots.items.comment.submit', 'Comment')}
            />
          </>
        }
      />
      {mic ? (
        <View style={styles.dictation}>
          <MobileNativeChatDictationLeading
            micActive={micActive}
            micStarting={mic.micStarting}
            micProcessing={mic.micProcessing}
            cancelRef={cancelRef}
          >
            {null}
          </MobileNativeChatDictationLeading>
        </View>
      ) : null}
      {error || notice ? (
        <View style={styles.notice}>
          {notice && !error && !online ? <WifiOff size={12} color={colors.textSecondary} /> : null}
          <Text style={[styles.noticeText, error ? styles.errorText : null]}>
            {error ?? notice}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

// Chat's composer box: the idle pill is its collapsed one (56 pt, + and Send 8 in, its 1 pt edge counted),
// and in use it opens to its card's 12 pt inset.
const stylesSheet = themedStyleSheet((colors) => ({
  box: {
    marginTop: spacing.sm,
    borderWidth: 1,
    borderColor: colors.composerBorder,
    borderRadius: radii.floating,
    backgroundColor: colors.composerSurface
  },
  pill: { padding: COMPOSER_PILL_GAP },
  card: { padding: spacing.md },
  quote: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  quoteText: { flex: 1, minWidth: 0 },
  dictation: { flexDirection: 'row', alignItems: 'center' },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    marginTop: spacing.xs
  },
  noticeText: { ...type.chatMeta, flex: 1, color: colors.textSecondary },
  errorText: { color: colors.statusRed }
}))
