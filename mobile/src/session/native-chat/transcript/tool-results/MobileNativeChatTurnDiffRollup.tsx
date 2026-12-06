import { StyleSheet } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import {
  NATIVE_CHAT_TURN_DIFF_FILE_LIMIT,
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../src/shared/native-chat/tools/native-chat-turn-diffs'
import { MobileNativeChatDiffCard } from './MobileNativeChatDiffCard'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { transcriptPressed, zoomedText } from '../messages/mobile-native-chat-message-styles'
import { nativeChatEditFileBaseName } from '../../../../../../src/shared/native-chat/tools/native-chat-edit-model'
import { visibleWithOverflow } from '../../../../../../src/shared/list-overflow'

function FileRow({
  file,
  fontScale
}: {
  file: NativeChatTurnDiffFile
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const domain = useMobileColors()
  const [open, setOpen] = useMobileNativeChatDisclosure(
    `turn-diff:${file.edits[0]?.target.messageId}:${file.path}`,
    false
  )
  const zoom = zoomedText('footnote', fontScale)
  const name = nativeChatEditFileBaseName(file.path)
  return (
    <View>
      <Pressable
        className="min-h-8 flex-row items-center gap-2"
        style={({ pressed }) => pressed && transcriptPressed}
        accessibilityRole="button"
        accessibilityLabel={file.path}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        <Text variant="footnote" className="max-w-[65%] shrink" style={zoom} numberOfLines={1}>
          {name}
        </Text>
        <Text variant="footnote" tone="muted" className="flex-1" style={zoom} numberOfLines={1}>
          {file.path.slice(0, -name.length)}
        </Text>
        <Text variant="footnote" style={[TABULAR, { color: domain.gitDecorationAdded }, zoom]}>
          +{file.added}
        </Text>
        <Text variant="footnote" style={[TABULAR, { color: domain.gitDecorationDeleted }, zoom]}>
          -{file.removed}
        </Text>
        <ChevronRight
          size={16 * fontScale}
          color={colors.mutedForeground}
          strokeWidth={ICON_STROKE}
          style={open ? CARET_OPEN : undefined}
        />
      </Pressable>
      {open
        ? file.edits.map((edit) => {
            const patch = nativeChatTurnDiffEditFile(edit)
            const key = `turn-diff-card:${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`
            return patch ? (
              <MobileNativeChatDiffCard
                key={key}
                file={patch}
                fontScale={fontScale}
                initialOpen
                disclosureKey={key}
                rootIdentity={key}
              />
            ) : null
          })
        : null}
    </View>
  )
}

/** A turn's file changes as one quiet line, "Changed 3 files +12 −4 ›", which opens to the files. */
export function MobileNativeChatTurnDiffRollup({
  diff,
  fontScale
}: {
  diff: NativeChatTurnDiff
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const domain = useMobileColors()
  const t = useMobileTranslation()
  const turnKey = diff.files[0]?.edits[0]?.target.messageId
  const [open, setOpen] = useMobileNativeChatDisclosure(`turn-diff-open:${turnKey}`, false)
  const [showAll, setShowAll] = useMobileNativeChatDisclosure(`turn-diff-files:${turnKey}`, false)
  const { visible: files, hiddenCount: remaining } = visibleWithOverflow(
    diff.files,
    showAll ? diff.files.length : NATIVE_CHAT_TURN_DIFF_FILE_LIMIT
  )
  const zoom = zoomedText('footnote', fontScale)
  return (
    <View className="mx-4 mb-3 border-separator" style={HAIRLINE_ROWS}>
      {/* The 44 pt target reaches down only: a turn's status line can sit right above it. */}
      <Pressable
        className="-mb-1.5 min-h-[38px] flex-row items-center gap-2 pb-1.5"
        style={({ pressed }) => pressed && transcriptPressed}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        <Text variant="footnote" tone="muted" className="shrink" style={zoom} numberOfLines={1}>
          {t('components.native-chat.turnDiff.changed', 'Changed {{count}} files', {
            count: diff.files.length,
            defaultValue_one: 'Changed {{count}} file'
          })}
        </Text>
        <Text variant="footnote" style={[TABULAR, { color: domain.gitDecorationAdded }, zoom]}>
          +{diff.added}
        </Text>
        <Text variant="footnote" style={[TABULAR, { color: domain.gitDecorationDeleted }, zoom]}>
          −{diff.removed}
        </Text>
        {diff.truncated ? (
          <Text variant="footnote" tone="muted" className="shrink" style={zoom} numberOfLines={1}>
            {t('components.native-chat.turnDiff.partial', 'Partial diff')}
          </Text>
        ) : null}
        <View className="ml-auto" style={open ? CARET_OPEN : undefined}>
          <ChevronRight
            size={16 * fontScale}
            color={colors.mutedForeground}
            strokeWidth={ICON_STROKE}
          />
        </View>
      </Pressable>
      {open ? (
        <>
          {files.map((file) => (
            <FileRow key={file.path} file={file} fontScale={fontScale} />
          ))}
          {remaining > 0 ? (
            <Pressable
              accessibilityRole="button"
              className="min-h-8 flex-row items-center gap-2"
              style={({ pressed }) => pressed && transcriptPressed}
              onPress={() => setShowAll(true)}
            >
              <Text variant="footnote" tone="muted" className="shrink" style={zoom}>
                {t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
                  count: remaining
                })}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
    </View>
  )
}

const TABULAR = { fontVariant: ['tabular-nums'] } as const
const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const
const HAIRLINE_ROWS = {
  borderTopWidth: StyleSheet.hairlineWidth,
  borderBottomWidth: StyleSheet.hairlineWidth
} as const
