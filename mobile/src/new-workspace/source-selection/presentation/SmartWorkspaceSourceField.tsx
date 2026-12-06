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
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { TaskProviderLogo } from '../../../components/icons/TaskProviderLogo'
import { Icon, type UiIcon } from '../../../ui/icon'
import { MotionSurface, Pressable, View } from '../../../ui/primitives'
import { pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { Text } from '../../../ui/components/Text'
import { SmartSourceNameInput } from './SmartSourceNameInput'

type Props = {
  composer: MobileComposerSource
  label: string
  disabled?: boolean
  onOpenExternalUrl: (url: string) => void
  // Disable form focus while drawer opens/closes; native focus restoration must not reopen it via onFocus.
  interactive: boolean
  onBeforeOpen?: () => void
  onOpenDrawer: () => void
}

const SELECTION_ICON: Record<Exclude<SmartNameSelection['kind'], 'linear' | 'jira'>, UiIcon> = {
  'github-pr': GitPullRequest,
  'gitlab-mr': GitMerge,
  'github-issue': CircleDot,
  'gitlab-issue': CircleDot,
  branch: GitBranch
}

function SelectionIcon({ kind }: { kind: SmartNameSelection['kind'] }) {
  const colors = useUiColors()
  if (kind === 'linear' || kind === 'jira') {
    return <TaskProviderLogo provider="linear" size={20} color={colors.mutedForeground} />
  }
  return <Icon icon={SELECTION_ICON[kind]} size={20} color={colors.mutedForeground} />
}

// The 36 clear box grows to a 44 touch box, as TextField's clear button.
const ACTION_HIT_SLOP = 4

/** The form's "Start from" field: a name, or the source a workspace is created from. */
export function SmartWorkspaceSourceField({
  composer,
  label,
  disabled,
  onOpenExternalUrl,
  interactive,
  onBeforeOpen,
  onOpenDrawer
}: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const selection = composer.smartNameSelection

  function openDrawer(): void {
    if (disabled) {
      return
    }
    onBeforeOpen?.()
    onOpenDrawer()
  }

  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
          {label}
        </Text>
        <Text variant="footnote" tone="muted" numberOfLines={1}>
          {t('components.smartWorkspaceSourceField.optionalLabel', 'Optional')}
        </Text>
      </View>
      {selection ? (
        <View className="h-11 flex-row items-center gap-3 rounded-md bg-fill pr-1 pl-3">
          <SelectionIcon kind={selection.kind} />
          <Text numberOfLines={1} className="min-w-0 flex-1 basis-0">
            {selection.label}
          </Text>
          <View className="flex-row items-center">
            {selection.url ? (
              <SourceFieldAction
                color={colors.faintForeground}
                icon={ExternalLink}
                role="link"
                label={t(
                  'components.smartWorkspaceSourceField.openSelectedSource',
                  'Open selected source'
                )}
                onPress={() => {
                  if (selection.url) {
                    onOpenExternalUrl(selection.url)
                  }
                }}
              />
            ) : null}
            <SourceFieldAction
              color={colors.faintForeground}
              icon={X}
              role="button"
              label={t(
                'components.smartWorkspaceSourceField.clearSelectedSource',
                'Clear selected source'
              )}
              onPress={composer.handleClearSmartNameSelection}
            />
          </View>
        </View>
      ) : (
        // Use real TextInput sharing composer.name with docked picker field so typed text survives native focus handoff.
        <SmartSourceNameInput
          value={composer.name}
          onChangeText={composer.setName}
          onFocus={openDrawer}
          disabled={disabled}
          // A non-interactive sheet is mid-swap, not disabled, so it stays undimmed.
          editable={interactive}
          placeholder={t(
            'components.smartWorkspaceSourceField.searchPlaceholder',
            'Type a name or search a source'
          )}
          accessibilityLabel={label}
          autoCapitalize="none"
          autoCorrect={false}
          // Return opens picker, never submits create form during focus handoff.
          blurOnSubmit={false}
          showSoftInputOnFocus={false}
        />
      )}
      {composer.forkPushWarning ? (
        <Text variant="footnote" tone="warning">
          {composer.forkPushWarning}
        </Text>
      ) : null}
    </View>
  )
}

function SourceFieldAction({
  icon,
  role,
  label,
  onPress,
  color
}: {
  icon: UiIcon
  role: 'link' | 'button'
  label: string
  onPress: () => void
  color: string
}) {
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      hitSlop={ACTION_HIT_SLOP}
      onPress={onPress}
    >
      {({ pressed }) => (
        <MotionSurface
          className="size-9 items-center justify-center"
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          <Icon icon={icon} size={20} color={color} />
        </MotionSurface>
      )}
    </Pressable>
  )
}
