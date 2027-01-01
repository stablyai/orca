import { Text, View } from 'react-native'
import { nativeChatEditFileBaseName } from '#shared/native-chat/tools/native-chat-edit-model'
import type { NativeChatApprovalChange } from '#shared/native-chat/input/native-chat-approval-change'
import { TailClippedText } from '../../../../components/list/TailClippedText'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { toolStylesSheet } from '../../transcript/tool-results/mobile-native-chat-tool-styles'
import { DiffCounts } from '../../transcript/tool-results/MobileNativeChatTurnDiffRollup'

const PREVIEW_LINES = 6

/** The first changed lines an approval asks for; the card's Show all shows the whole detail. */
export function MobileNativeChatPermissionChange({
  change
}: {
  change: NativeChatApprovalChange
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const diff = useThemedStyles(toolStylesSheet)
  const { path } = change
  const name = path === null ? null : nativeChatEditFileBaseName(path)
  return (
    <View testID="native-chat-approval-change" style={styles.change}>
      {path !== null && name !== null ? (
        <View style={styles.file}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          <TailClippedText style={styles.folder}>{path.slice(0, -name.length)}</TailClippedText>
          <DiffCounts added={change.added} removed={change.removed} fontScale={1} />
        </View>
      ) : null}
      <View>
        {change.lines.slice(0, PREVIEW_LINES).map((line) => (
          <View
            key={line.row}
            style={[
              diff.diffRow,
              line.kind === 'add' ? diff.diffAddGround : diff.diffDelGround,
              line.startsRegion && styles.region
            ]}
          >
            <Text
              style={[
                styles.code,
                diff.diffSign,
                line.kind === 'add' ? diff.diffAddText : diff.diffDelText
              ]}
            >
              {line.kind === 'add' ? '+' : '-'}
            </Text>
            <Text selectable style={[styles.code, diff.diffText]} numberOfLines={3}>
              {line.text}
            </Text>
          </View>
        ))}
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  change: { gap: spacing.xsm },
  file: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  name: { ...type.footnote, flexShrink: 1, color: colors.textPrimary },
  folder: { ...type.footnote, flex: 1, minWidth: 0, color: colors.answerCardTextSecondary },
  region: { marginTop: spacing.xs },
  code: { ...type.codeDense, color: colors.textPrimary }
}))
