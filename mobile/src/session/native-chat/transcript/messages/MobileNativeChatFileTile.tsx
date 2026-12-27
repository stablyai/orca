import { FileText } from 'lucide-react-native'
import { useContext, useEffect, useState } from 'react'
import { Image, Pressable, Text } from 'react-native'
import { getRuntimePathBasename } from '../../../../../../src/shared/file-access/cross-platform-path'
import type { NativeChatBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileMarkdownLinksContext } from '../../../../components/markdown/links/mobile-markdown-links-context'
import { usePdfThumbnailer } from '../../../../platform/document-viewing/pdf-thumbnail'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { splitUserFileMentions } from './mobile-native-chat-file-mentions'
import { stylesSheet as messageStylesSheet } from './mobile-native-chat-message-styles'

// A document the user shared, drawn where photos sit: a PDF's first page when the shell can render it,
// otherwise its name. Tapping opens it like any mentioned file.
function MobileNativeChatFileTile({
  path,
  onLongPress
}: {
  path: string
  onLongPress?: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const messageStyles = useThemedStyles(messageStylesSheet)
  const onOpenFile = useMobileNativeChatOpenFile()
  const worktreeId = useContext(MobileNativeChatRowOverlaysContext).imageSource?.worktreeId
  const thumbnailer = usePdfThumbnailer()
  const [page, setPage] = useState<{ path: string; uri: string } | null>(null)
  // The thumbnailer reads from the workspace; the mention is relative to the folder the chat runs in.
  const links = useContext(MobileMarkdownLinksContext)
  const pdfPath = /\.pdf$/i.test(path) ? (links?.workspaceRelativePath?.(path) ?? null) : null
  useEffect(() => {
    if (!pdfPath || !thumbnailer || !worktreeId) {
      return
    }
    let live = true
    void thumbnailer(worktreeId, pdfPath).then((uri) => {
      if (live && uri) {
        setPage({ path: pdfPath, uri })
      }
    })
    return () => {
      live = false
    }
  }, [pdfPath, thumbnailer, worktreeId])
  const name = getRuntimePathBasename(path)
  return (
    <Pressable
      style={({ pressed }) => [messageStyles.imageThumb, styles.tile, pressed && pressedStyle]}
      onPress={onOpenFile ? () => onOpenFile(path) : undefined}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={name}
    >
      {page?.path === pdfPath ? (
        <Image source={{ uri: page.uri }} style={styles.page} resizeMode="cover" />
      ) : (
        <FileText size={28} color={colors.textSecondary} strokeWidth={1.75} />
      )}
      <Text style={styles.name} numberOfLines={1}>
        {name}
      </Text>
    </Pressable>
  )
}

// One tile per file the user's message mentions on a line of its own, however often it does.
export function MobileNativeChatFileTiles({
  blocks,
  onLongPress
}: {
  blocks: readonly NativeChatBlock[]
  onLongPress?: () => void
}): React.JSX.Element[] {
  return [...new Set(splitUserFileMentions(blocks).paths)].map((path) => (
    <MobileNativeChatFileTile key={path} path={path} onLongPress={onLongPress} />
  ))
}

const stylesSheet = themedStyleSheet((colors) => ({
  tile: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  page: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  name: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
    color: colors.textPrimary,
    backgroundColor: colors.bgRaised
  }
}))
