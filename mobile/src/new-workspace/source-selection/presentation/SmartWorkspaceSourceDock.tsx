import type { ReactNode, RefObject } from 'react'
import { StyleSheet, type TextInputInstance } from 'react-native'
import type { SmartNameMode } from '../../../../../src/shared/new-workspace/smart-workspace-source-results'
import { MR_STATE_FILTER_OPTIONS, type SmartModeOption } from '../mobile-smart-source-modes'
import type { MrStateFilter } from '../mobile-composer-source-types'
import type { MobileComposerSource } from '../use-mobile-composer-source'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { cn, MotionSurface, Pressable, View } from '../../../ui/primitives'
import { pressScaleStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { Text } from '../../../ui/components/Text'
import { SmartSourceModeIcon } from './SmartSourceModeIcon'
import { SmartSourceNameInput } from './SmartSourceNameInput'

// The source sheet's bottom dock: the MR state filter, the mode chips and the name/search input.
// Pinned under the results so the flex-greedy list can't push the input below the keyboard.
export function SmartWorkspaceSourceDock({
  composer,
  inputRef,
  modes,
  mode,
  onModeChange,
  mrStateFilter,
  onMrStateFilterChange,
  onSubmit
}: {
  composer: MobileComposerSource
  inputRef: RefObject<TextInputInstance | null>
  modes: readonly SmartModeOption[]
  mode: SmartNameMode
  onModeChange: (mode: SmartNameMode) => void
  mrStateFilter: MrStateFilter
  onMrStateFilterChange: (filter: MrStateFilter) => void
  onSubmit: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <View
      className="z-2 shrink-0 gap-2 border-separator bg-popover px-4 py-2"
      style={{ borderTopWidth: StyleSheet.hairlineWidth }}
    >
      {mode === 'gitlab' ? (
        <View className="flex-row flex-wrap gap-1">
          {MR_STATE_FILTER_OPTIONS.map((option) => (
            <SourceChip
              key={option.id}
              shape="filter"
              label={option.label(t)}
              selected={option.id === mrStateFilter}
              onPress={() => onMrStateFilterChange(option.id)}
            />
          ))}
        </View>
      ) : null}

      <View className="flex-row flex-wrap gap-1">
        {modes.map((option) => {
          const selected = option.id === mode
          return (
            <SourceChip
              key={option.id}
              shape="tab"
              label={option.label(t)}
              selected={selected}
              icon={
                <SmartSourceModeIcon
                  icon={option.icon}
                  color={selected ? colors.brandText : colors.mutedForeground}
                />
              }
              onPress={() => onModeChange(option.id)}
            />
          )
        })}
      </View>

      <SmartSourceNameInput
        inputRef={inputRef}
        value={composer.name}
        onChangeText={composer.setName}
        placeholder={t(
          'components.smartWorkspaceSourceDrawer.searchPlaceholder',
          'Type a name or search a source'
        )}
        autoCapitalize="none"
        autoCorrect={false}
        // Still request native auto-focus; the delayed ref focus is the reliable path.
        autoFocus
        returnKeyType="done"
        onSubmitEditing={onSubmit}
        blurOnSubmit={false}
      />
    </View>
  )
}

// Selected chips take Paper's tinted chip (brand-subtle, brand-text, medium).
const CHIP_CLASS = {
  tab: 'flex-row items-center gap-1 rounded-md px-2.5 py-1.5',
  filter: 'flex-row items-center rounded-full px-3 py-1'
} as const

function SourceChip({
  shape,
  label,
  selected,
  icon,
  onPress
}: {
  shape: keyof typeof CHIP_CLASS
  label: string
  selected: boolean
  icon?: ReactNode
  onPress: () => void
}) {
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(CHIP_CLASS[shape], selected ? 'bg-brand-subtle' : 'bg-fill')}
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {icon}
          <Text
            variant={shape === 'tab' ? 'footnote' : 'caption'}
            tone={selected ? 'brand' : 'muted'}
            weight={selected ? 'medium' : 'regular'}
          >
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}
