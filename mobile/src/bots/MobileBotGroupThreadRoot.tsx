import { useEffect, useMemo, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import type { BotGroupTranscript } from '../../../src/shared/bots/groups/bot-group-transcript'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { scaledType } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupPostView } from './bot-group-operations'

/** The message a thread was opened from, read again with each room page, above the thread. */
export function MobileBotGroupThreadRoot({
  client,
  data,
  postId,
  fontScale
}: {
  client: RpcClient
  data: BotGroupTranscript
  postId: string
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [post, setPost] = useState<{ postId: string; author: string | null; text: string } | null>(
    null
  )
  const groupId = data.group.id
  useEffect(() => {
    let closed = false
    const load = async () => {
      const [found] = groupPostView.interpret(
        await groupPostView.request(client, { groupId, postId })
      ).posts
      if (!closed && found) {
        const author = found.author.id === null ? null : found.author.name
        setPost({ postId: found.postId, author, text: found.text })
      }
    }
    void load().catch(() => undefined)
    return () => {
      closed = true
    }
  }, [client, groupId, postId, data])
  const text = post?.postId === postId ? post.text : undefined
  const row = useMemo<NativeChatMessage | null>(
    () =>
      text === undefined
        ? null
        : {
            id: `thread-root:${postId}`,
            role: 'assistant',
            blocks: [{ type: 'text', text }],
            timestamp: null,
            source: 'transcript'
          },
    [postId, text]
  )
  return row ? (
    <View style={styles.root}>
      <Text style={[styles.name, scaledType(typography.metaSize, fontScale, 4)]}>
        {post?.author ?? t('bots.groups.post.you', 'You')}
      </Text>
      <MobileNativeChatMessage message={row} fontScale={fontScale} withoutMeta />
    </View>
  ) : null
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: {
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  name: { color: colors.textPrimary, paddingHorizontal: spacing.lg }
}))
