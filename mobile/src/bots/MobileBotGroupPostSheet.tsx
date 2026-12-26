// What a tap on a post's "…" offers: react, reply in a thread, copy its link and, on your own words, edit.
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Link, MessageSquare, Pencil } from 'lucide-react-native'
import { formatBotGroupPostLink } from '../../../src/shared/bots/groups/bot-group-post-link'
import {
  BOT_GROUP_QUICK_REACTIONS,
  BOT_GROUP_ROOM_LIMITS
} from '../../../src/shared/bots/groups/bot-group-room-marks'
import { KeyedBottomDrawer } from '../components/bottom-drawer/keyed-bottom-drawer'
import { TextField } from '../components/composer-input/TextField'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { ActionSheetContent } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileCopyFeedback } from '../platform/clipboard/use-mobile-copy-feedback'
import { SettingsNote } from '../settings/settings-screen-frame'
import { feedback, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { botFailureMessage } from './core/bot-failure-message'
import type { MobileBotGroupMarks, MobileBotGroupPostMenu } from './use-mobile-bot-group-marks'

type SheetProps = {
  groupId: string
  threadId: string | undefined
  marks: MobileBotGroupMarks
  edit: (postId: string, text: string) => Promise<void>
  onClose: () => void
}

export function MobileBotGroupPostSheet({
  post,
  ...props
}: SheetProps & { post: MobileBotGroupPostMenu | null }) {
  return (
    <KeyedBottomDrawer sheet={post} sheetKey={(sheet) => sheet.postId} onClose={props.onClose}>
      {(shown) => <PostSheetContent key={shown.postId} post={shown} {...props} />}
    </KeyedBottomDrawer>
  )
}

function PostSheetContent({
  post: { postId, editText, opensThread = true },
  groupId,
  threadId,
  marks,
  edit,
  onClose
}: SheetProps & { post: MobileBotGroupPostMenu }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { copyText, copiedText, copiedLabel, copyAnnouncement } = useMobileCopyFeedback()
  const mark = marks.byPost.get(postId)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const editLabel = t('bots.groups.post.edit', 'Edit')
  if (draft !== null) {
    const save = () => {
      setSaving(true)
      setError(null)
      void edit(postId, draft.trim())
        .then(onClose)
        .catch((failure: unknown) => setError(botFailureMessage(failure) ?? String(failure)))
        .finally(() => setSaving(false))
    }
    return (
      <>
        <SheetHeader
          title={t('bots.groups.post.editTitle', 'Edit message')}
          leading={{ label: t('common.cancel', 'Cancel'), onPress: onClose }}
          trailing={{
            label: t('common.save', 'Save'),
            onPress: save,
            disabled: draft.trim() === '',
            busy: saving
          }}
        />
        <TextField
          accessibilityLabel={editLabel}
          value={draft}
          onChangeText={setDraft}
          multiline
          autoFocus
          maxLength={BOT_GROUP_ROOM_LIMITS.text}
          editable={!saving}
          style={styles.field}
        />
        <SettingsNote error={error !== null}>
          {error ??
            t(
              'bots.groups.post.editNote',
              'Bots read the new words next time; they don’t answer again.'
            )}
        </SettingsNote>
      </>
    )
  }
  const link = formatBotGroupPostLink({ groupId, threadId, postId })
  return (
    <>
      <ActionSheetContent
        title={t('bots.groups.post.actions', 'Message')}
        centeredTitle
        actions={[
          ...(marks.openThread && opensThread
            ? [
                {
                  label: t('bots.groups.post.thread', 'Reply in thread'),
                  icon: MessageSquare,
                  onPress: () => {
                    marks.openThread?.(postId)
                    onClose()
                  }
                }
              ]
            : []),
          {
            label: copiedText === link ? copiedLabel : t('bots.groups.post.copyLink', 'Copy link'),
            icon: Link,
            onPress: () =>
              void copyText(link, () =>
                setError(t('bots.groups.post.linkNotCopied', 'Couldn’t copy the link.'))
              )
          },
          ...(editText === undefined
            ? []
            : [
                {
                  label: editLabel,
                  icon: Pencil,
                  onPress: () => {
                    setError(null)
                    setDraft(mark?.edit?.text ?? editText)
                  }
                }
              ])
        ]}
      >
        <View style={styles.reactions}>
          {BOT_GROUP_QUICK_REACTIONS.map((emoji) => {
            const mine = mark?.reactions.some(
              (reaction) =>
                reaction.emoji === emoji && reaction.by.some((actor) => actor.id === null)
            )
            return (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={emoji}
                accessibilityState={{ selected: mine === true }}
                onPress={() => {
                  marks.react(postId, emoji)
                  onClose()
                }}
                style={({ pressed }) => [
                  styles.reaction,
                  mine && styles.mine,
                  pressed && { opacity: feedback.pressedOpacity }
                ]}
              >
                <Text style={styles.emoji}>{emoji}</Text>
              </Pressable>
            )
          })}
        </View>
      </ActionSheetContent>
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
      {copyAnnouncement}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  field: { marginTop: spacing.sm, minHeight: 96 },
  reactions: { flexDirection: 'row', justifyContent: 'space-between', paddingBottom: spacing.md },
  reaction: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill
  },
  mine: { backgroundColor: colors.bgRaised },
  emoji: { fontSize: 22 }
}))
