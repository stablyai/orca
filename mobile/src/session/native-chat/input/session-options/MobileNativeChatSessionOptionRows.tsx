import type { ReactElement, ReactNode } from 'react'
import { ChevronDown, ShieldAlert, type LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { ListRow } from '../../../../components/list/ListGroup'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { pressScaleStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import {
  sessionOptionValueMarker,
  type SessionOptionDescriptor,
  type SessionOptionSelectChoice,
  type SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionOptionActionLabel,
  nativeChatSessionOptionLabel
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import {
  loneFastTier,
  speedButtonTiers
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-speed-tiers'
import { mobileNativeChatSessionOptionSay } from './native-chat-session-option-copy'
import { mobileSessionOptionChoiceCopy } from './mobile-native-chat-session-option-labels'
import { orderEffortLevels } from '../../../../../../src/shared/agent-session/options/view/effort-level-order'
import { Switch } from '../../../../ui/components/Switch'
import { HostUpdateNotice } from '../../../../host-update-notice/HostUpdateNotice'
import { LEGACY_HOST_PERMISSION_VALUE } from '../../../../../../src/shared/agent-session/options/permissions/structured-agent-session-permission-option'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id'

export function SessionOptionCaption({ children }: { children: string }): React.JSX.Element {
  // A footnote under its group, lined up with the row text.
  return (
    <Text variant="footnote" tone="muted" className="px-4 pt-2">
      {children}
    </Text>
  )
}

export function SessionOptionLockCaption(): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <SessionOptionCaption>
      {t(
        'chat.sessionOptionPickers.settingsLocked',
        'Model settings unlock when this turn finishes.'
      )}
    </SessionOptionCaption>
  )
}

/** One target for the chat's options: the model's name (or a value), with Full access's shield. */
export function ModelPill({
  primary,
  warning,
  icon,
  leading,
  accessibleName,
  disabled,
  onPress
}: {
  primary: string
  warning: boolean
  icon?: LucideIcon
  /** Shown before the label, unlike `icon`, which replaces it. */
  leading?: LucideIcon
  accessibleName: string
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  // A held pick's clock never hides the full-access warning.
  const PillIcon = icon ?? (warning ? ShieldAlert : leading)
  return (
    <Pressable
      accessibilityLabel={accessibleName}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      className="max-w-full min-w-0"
    >
      {({ pressed }) => (
        // Paper's secondary capsule at the composer controls' 44.
        <MotionSurface
          className="h-11 max-w-full min-w-0 flex-row items-center gap-1 rounded-full bg-fill pr-3 pl-4"
          style={pressScaleStyle(pressed && !disabled, reduceMotion)}
        >
          {PillIcon ? (
            <Icon
              icon={PillIcon}
              size={16}
              color={
                warning
                  ? colors.warningText
                  : disabled
                    ? colors.faintForeground
                    : colors.mutedForeground
              }
            />
          ) : null}
          {!icon ? (
            <Text
              variant="subhead"
              weight="medium"
              tone={disabled ? 'faint' : 'foreground'}
              numberOfLines={1}
              ellipsizeMode="tail"
              className="min-w-0 shrink"
            >
              {primary}
            </Text>
          ) : null}
          <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
        </MotionSurface>
      )}
    </Pressable>
  )
}

/** A trailing value in a colour of its own, as Full access reads in amber. */
function TintedValue({ value, color }: { value: string; color: string }): React.JSX.Element {
  return (
    <Text tone="inherit" numberOfLines={1} className="max-w-[180px] shrink" style={{ color }}>
      {value}
    </Text>
  )
}

export function SessionOptionSummaryRow({
  label,
  value,
  subtitle,
  accessibleValue,
  valueColor,
  disabled,
  onPress
}: {
  label: string
  value: string
  /** Wraps under the label, for context too long for the one-line value. */
  subtitle?: string
  accessibleValue?: string
  valueColor?: string
  disabled: boolean
  onPress?: () => void
}): React.JSX.Element {
  const tinted = valueColor ? <TintedValue value={value} color={valueColor} /> : undefined
  const row = (
    <ListRow
      title={label}
      subtitle={subtitle}
      value={tinted ? undefined : value}
      accessory={tinted}
      navigates={onPress !== undefined}
      onPress={onPress}
      disabled={onPress !== undefined && disabled}
      accessibilityLabel={`${label}, ${accessibleValue ?? value}`}
    />
  )
  if (onPress) {
    return row
  }
  return (
    <View accessible accessibilityLabel={`${label}, ${accessibleValue ?? value}`}>
      {row}
    </View>
  )
}

type MoreChoices = { shown: boolean; onToggle: () => void }

type SelectRowProps = {
  disabled: boolean
  onSetOption: (value: SessionOptionValue) => void
  /** A leading mark per choice, as each permission mode has its icon. */
  choiceLeading?: (value: string) => ReactNode
  /** Whether search-only choices are revealed; without it they stay off the list. */
  moreChoices?: MoreChoices
}

type DescriptorRowsProps = SelectRowProps & {
  descriptor: SessionOptionDescriptor
  onInvokeAction: () => void
}

/** A Fast-only speed, which toggles on one row like Claude's Fast mode. */
function fastSpeedSwitch(descriptor: SessionOptionDescriptor) {
  const speed = speedButtonTiers(descriptor)
  const fast = speed ? loneFastTier(speed.tiers) : undefined
  return speed && fast ? { standard: speed.standard, fast } : null
}

export function showsSessionOptionAsSwitch(descriptor: SessionOptionDescriptor): boolean {
  return (
    !descriptor.action &&
    (descriptor.kind.type === 'boolean' || fastSpeedSwitch(descriptor) !== null)
  )
}

/** One descriptor's rows as an array, so a ListGroup can draw the separators between them. */
export function descriptorRowElements(
  {
    descriptor,
    disabled,
    onSetOption,
    onInvokeAction,
    choiceLeading,
    moreChoices
  }: DescriptorRowsProps,
  t: Translate
): ReactElement[] {
  const say = mobileNativeChatSessionOptionSay(t)
  const locked = disabled || !descriptor.settable
  // Why: flip-only and agent-picker options are actions, not values or radio choices.
  if (descriptor.action) {
    return [
      <ListRow
        key={descriptor.id}
        title={nativeChatSessionOptionActionLabel(descriptor, say)}
        disabled={locked}
        onPress={onInvokeAction}
      />
    ]
  }
  // An unknown baseline still renders a switch; the source marker prevents implying the value was confirmed.
  const fastSpeed = fastSpeedSwitch(descriptor)
  if (descriptor.kind.type === 'boolean' || fastSpeed) {
    const { kind } = descriptor
    const label = fastSpeed ? say('fastMode') : nativeChatSessionOptionLabel(descriptor, say)
    const marker = sessionOptionValueMarker(descriptor)
    return [
      <ListRow
        key={descriptor.id}
        title={label}
        value={
          marker === null
            ? undefined
            : marker === 'default'
              ? t('chat.sessionOptionRows.defaultMarker', 'Default')
              : t('chat.sessionOptionRows.notReportedMarker', 'Not reported')
        }
        accessory={
          <Switch
            accessibilityLabel={label}
            value={
              kind.type === 'boolean'
                ? kind.currentValue
                : kind.currentValue === fastSpeed?.fast.value
            }
            onValueChange={(next) =>
              onSetOption(
                fastSpeed ? (next ? fastSpeed.fast.value : fastSpeed.standard.value) : next
              )
            }
            disabled={locked}
          />
        }
      />
    ]
  }
  return browsedSelectItems(descriptor, moreChoices).map((item) =>
    selectItemRow(descriptor, item, { disabled, onSetOption, choiceLeading, moreChoices }, t)
  )
}

const MORE_CHOICES = 'more-choices'
/** A row of a select's list: one of its choices, or the More models toggle. */
export type SelectListItem = SessionOptionSelectChoice | typeof MORE_CHOICES

export function selectListItemKey(item: SelectListItem): string {
  return item === MORE_CHOICES ? MORE_CHOICES : item.value
}

/** A select's list while browsing: search-only choices stay out; folded ones follow a More models toggle. */
export function browsedSelectItems(
  descriptor: SessionOptionDescriptor,
  moreChoices?: MoreChoices
): SelectListItem[] {
  const { kind } = descriptor
  if (kind.type !== 'select') {
    return []
  }
  // A provider fallback is what runs, so the saved model stays pickable.
  const currentValue = descriptor.fallbackModel ?? kind.currentValue
  const choices =
    descriptor.category === 'thought_level' ? orderEffortLevels(kind.choices) : kind.choices
  const listed = choices.filter(
    (choice) =>
      !choice.hidden || choice.value === currentValue || choice.value === kind.currentValue
  )
  const more = moreChoices ? listed.filter((choice) => choice.legacy) : []
  const folded: SelectListItem[] =
    more.length > 0 && moreChoices ? [...(moreChoices.shown ? more : []), MORE_CHOICES] : []
  return [...listed.filter((choice) => !choice.legacy), ...folded]
}

/** One row of a select's list: a choice, checked when it is the one running, or the More models toggle. */
export function selectItemRow(
  descriptor: SessionOptionDescriptor,
  item: SelectListItem,
  { disabled, onSetOption, choiceLeading, moreChoices }: SelectRowProps,
  t: Translate
): ReactElement {
  if (item === MORE_CHOICES) {
    return (
      <ListRow
        key={MORE_CHOICES}
        title={
          moreChoices?.shown
            ? t('chat.sessionOptionRows.fewerModels', 'Fewer models')
            : t('chat.sessionOptionRows.moreModels', 'More models')
        }
        onPress={moreChoices?.onToggle}
      />
    )
  }
  if (
    descriptor.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID &&
    item.value === LEGACY_HOST_PERMISSION_VALUE
  ) {
    return (
      <HostUpdateNotice
        key={item.value}
        variant="row"
        feature={t(
          'chat.sessionOptionRows.permissionModesNeedNewerOrca',
          'Every chat here uses the same permissions. Choosing a mode per chat needs a newer version.'
        )}
      />
    )
  }
  const { kind } = descriptor
  // An unreported effort marks nothing, rather than reading as a confirmed choice.
  const marked =
    kind.type !== 'select' ||
    (descriptor.category === 'thought_level' && descriptor.valueSource === 'unknown')
      ? undefined
      : (descriptor.fallbackModel ?? kind.currentValue)
  const copy = mobileSessionOptionChoiceCopy(descriptor, item, t)
  return (
    <ListRow
      key={item.value}
      title={copy.label}
      subtitle={copy.description}
      leading={choiceLeading ? (choiceLeading(item.value) ?? null) : undefined}
      selected={item.value === marked}
      disabled={disabled || !descriptor.settable}
      onPress={() => onSetOption(item.value)}
    />
  )
}

export function DescriptorRows(props: DescriptorRowsProps): React.JSX.Element {
  const t = useMobileTranslation()
  return <>{descriptorRowElements(props, t)}</>
}
