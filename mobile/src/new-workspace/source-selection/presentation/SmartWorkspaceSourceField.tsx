import { Pressable, View } from 'react-native'
import {
  CircleDot,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  X
} from 'lucide-react-native'
import type { SmartNameSelection } from '../mobile-composer-source-types'
import type { MobileComposerSource } from '../use-mobile-composer-source'
import { spacing, pressedStyle } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { TaskProviderLogo } from '../../../components/icons/TaskProviderLogo'
import {
  LIST_LEADING_INSET,
  ListGroup,
  SectionHeader,
  ListRow
} from '../../../components/list/ListGroup'

type Props = {
  composer: MobileComposerSource
  label: string
  onClear: () => void
  onOpenExternalUrl: (url: string) => void
}

export function SelectionIcon({
  kind,
  size = 18
}: {
  kind: SmartNameSelection['kind']
  size?: number
}) {
  const colors = useMobileColors()
  if (kind === 'github-pr') {
    return <GitPullRequest size={size} color={colors.textSecondary} />
  }
  if (kind === 'gitlab-mr') {
    return <GitMerge size={size} color={colors.textSecondary} />
  }
  if (kind === 'github-issue' || kind === 'gitlab-issue') {
    return <CircleDot size={size} color={colors.textSecondary} />
  }
  if (kind === 'branch') {
    return <GitBranch size={size} color={colors.textSecondary} />
  }
  return <TaskProviderLogo provider={kind} size={size} color={colors.textSecondary} />
}

/** The picked issue, PR or branch a workspace is created from; nothing until one is picked. */
export function SmartWorkspaceSourceField({ composer, label, onClear, onOpenExternalUrl }: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const selection = composer.smartNameSelection
  if (!selection) {
    return null
  }

  return (
    <>
      <SectionHeader title={label} />
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        <ListRow
          key="selection"
          title={selection.label}
          leading={<SelectionIcon kind={selection.kind} />}
          accessory={
            <View style={styles.actions}>
              {selection.url ? (
                <Pressable
                  style={({ pressed }) => [styles.action, pressed && pressedStyle]}
                  accessibilityRole="link"
                  accessibilityLabel={t(
                    'components.smartWorkspaceSourceField.openSelectedSource',
                    'Open selected source'
                  )}
                  hitSlop={6}
                  onPress={() => {
                    if (selection.url) {
                      onOpenExternalUrl(selection.url)
                    }
                  }}
                >
                  <ExternalLink size={17} color={colors.textSecondary} />
                </Pressable>
              ) : null}
              <Pressable
                style={({ pressed }) => [styles.action, pressed && pressedStyle]}
                accessibilityRole="button"
                accessibilityLabel={t(
                  'components.smartWorkspaceSourceField.clearSelectedSource',
                  'Clear selected source'
                )}
                hitSlop={6}
                onPress={onClear}
              >
                <X size={17} color={colors.textSecondary} />
              </Pressable>
            </View>
          }
        />
      </ListGroup>
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // The 36 pt hit boxes reach into the row's padding so the glyphs line up with its edge.
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    marginRight: -spacing.sm
  },
  action: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
