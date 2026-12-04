// Cards' interactive components on the phone. Inputs write their binding locally (no model call);
// only a Button tap reaches the agent, as the person's own visible message.

import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { Circle, CircleDot, Square, SquareCheck } from 'lucide-react-native'
import { MobileSlider } from '../../../components/controls/MobileSlider'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { pressedStyle } from '../../../theme/mobile-theme'
import { triggerSelection } from '../../../platform/haptics/haptics'
import { isOrcaUiObject } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
import type { OrcaUiComponent } from '../../../../../src/shared/native-chat/cards/orca-ui-catalog'
import {
  orcaUiBindingPath,
  orcaUiFailedChecks,
  resolveOrcaUiBoolean,
  resolveOrcaUiNumber,
  resolveOrcaUiString,
  resolveOrcaUiStringList,
  type OrcaUiScope
} from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import { cardStyles } from './mobile-native-chat-card-styles'
import {
  useMobileNativeChatCardRender,
  type MobileNativeChatCardNodeProps
} from './mobile-native-chat-card-render'

function useBinding(component: OrcaUiComponent, scope: OrcaUiScope) {
  const render = useMobileNativeChatCardRender()
  const path = orcaUiBindingPath(component.value, scope)
  return {
    path,
    set: (value: string | number | boolean | string[]) => {
      if (path) {
        render.write(path, value)
      }
    }
  }
}

function labelOf(component: OrcaUiComponent, scope: OrcaUiScope): string {
  const accessibility = component['@accessibility']
  if (isOrcaUiObject(accessibility) && accessibility.label !== undefined) {
    return resolveOrcaUiString(accessibility.label, scope)
  }
  return component.label === undefined ? '' : resolveOrcaUiString(component.label, scope)
}

export function MobileNativeChatCardButton({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const render = useMobileNativeChatCardRender()
  const failed = orcaUiFailedChecks(component, scope)
  const child =
    typeof component.child === 'string' ? render.components.get(component.child) : undefined
  const text =
    child?.component === 'Text' ? resolveOrcaUiString(child.text, scope) : labelOf(component, scope)
  const disabled = !render.act || render.sending || failed.length > 0
  const primary = component.variant === 'primary'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={labelOf(component, scope) || text}
      accessibilityHint={failed[0]}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => render.act?.(component, scope, text)}
      style={({ pressed }) => [
        styles.button,
        primary && styles.buttonPrimary,
        component.variant === 'borderless' && styles.buttonBorderless,
        disabled && styles.disabled,
        pressed && pressedStyle
      ]}
    >
      <Text style={[styles.buttonText, primary && styles.buttonTextPrimary]}>{text}</Text>
    </Pressable>
  )
}

export function MobileNativeChatCardTextField({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const { path, set } = useBinding(component, scope)
  const [touched, setTouched] = useState(false)
  const errors = touched ? orcaUiFailedChecks(component, scope) : []
  const label = labelOf(component, scope)
  const number = component.variant === 'number'
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={resolveOrcaUiString(component.value, scope)}
        placeholder={
          component.placeholder === undefined
            ? undefined
            : resolveOrcaUiString(component.placeholder, scope)
        }
        placeholderTextColor={colors.textMuted}
        editable={path !== null}
        multiline={component.variant === 'longText'}
        secureTextEntry={component.variant === 'obscured'}
        keyboardType={number ? 'decimal-pad' : 'default'}
        onBlur={() => setTouched(true)}
        onChangeText={(text) =>
          set(number && text !== '' && Number.isFinite(Number(text)) ? Number(text) : text)
        }
        style={[styles.field, errors.length > 0 && styles.fieldInvalid]}
      />
      {errors.length > 0 ? <Text style={styles.fieldError}>{errors.join(' · ')}</Text> : null}
    </View>
  )
}

function Check({
  checked,
  radio,
  label,
  onPress,
  disabled
}: {
  checked: boolean
  radio: boolean
  label: string
  onPress: () => void
  disabled?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const Icon = radio ? (checked ? CircleDot : Circle) : checked ? SquareCheck : Square
  return (
    <Pressable
      accessibilityRole={radio ? 'radio' : 'checkbox'}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => {
        triggerSelection()
        onPress()
      }}
      style={({ pressed }) => [styles.check, pressed && pressedStyle]}
    >
      <Icon size={20} color={checked ? colors.textPrimary : colors.textMuted} />
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  )
}

export function MobileNativeChatCardCheckBox({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const { path, set } = useBinding(component, scope)
  const checked = resolveOrcaUiBoolean(component.value, scope)
  return (
    <Check
      radio={false}
      checked={checked}
      label={labelOf(component, scope)}
      disabled={path === null}
      onPress={() => set(!checked)}
    />
  )
}

export function MobileNativeChatCardChoicePicker({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const { set } = useBinding(component, scope)
  const [filter, setFilter] = useState('')
  const selected = resolveOrcaUiStringList(component.value, scope)
  const picked = new Set(selected)
  const multiple = component.variant === 'multipleSelection'
  const all = (Array.isArray(component.options) ? component.options : []).flatMap((option) =>
    isOrcaUiObject(option) && typeof option.value === 'string'
      ? [{ value: option.value, label: resolveOrcaUiString(option.label, scope) }]
      : []
  )
  const options =
    component.filterable === true && filter
      ? all.filter((o) => o.label.toLowerCase().includes(filter.toLowerCase()))
      : all
  const toggle = (value: string): void =>
    set(
      multiple
        ? picked.has(value)
          ? selected.filter((v) => v !== value)
          : [...selected, value]
        : [value]
    )
  const label = component.label === undefined ? '' : resolveOrcaUiString(component.label, scope)
  return (
    <View
      style={{ gap: 6 }}
      accessibilityRole={multiple ? undefined : 'radiogroup'}
      accessibilityLabel={label || undefined}
    >
      {label ? <Text style={styles.label}>{label}</Text> : null}
      {component.filterable === true ? (
        <TextInput
          value={filter}
          onChangeText={setFilter}
          placeholderTextColor={colors.textMuted}
          style={styles.field}
        />
      ) : null}
      {component.displayStyle === 'chips' ? (
        <View style={styles.row}>
          {options.map((option) => {
            const on = picked.has(option.value)
            return (
              <Pressable
                key={option.value}
                accessibilityRole={multiple ? 'checkbox' : 'radio'}
                accessibilityState={{ checked: on }}
                onPress={() => {
                  triggerSelection()
                  toggle(option.value)
                }}
                style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && pressedStyle]}
              >
                <Text style={styles.chipText}>{option.label}</Text>
              </Pressable>
            )
          })}
        </View>
      ) : (
        options.map((option) => (
          <Check
            key={option.value}
            radio={!multiple}
            checked={picked.has(option.value)}
            label={option.label}
            onPress={() => toggle(option.value)}
          />
        ))
      )}
    </View>
  )
}

export function MobileNativeChatCardSlider({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const { path, set } = useBinding(component, scope)
  const min = typeof component.min === 'number' ? component.min : 0
  const max = typeof component.max === 'number' && component.max > min ? component.max : min + 1
  const steps = typeof component.steps === 'number' && component.steps >= 1 ? component.steps : null
  const value = Math.min(max, Math.max(min, resolveOrcaUiNumber(component.value, scope) ?? min))
  const label = labelOf(component, scope)
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.sliderHead}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value}>{value}</Text>
      </View>
      <MobileSlider
        value={value}
        min={min}
        max={max}
        step={steps ? (max - min) / steps : max - min <= 100 ? 1 : (max - min) / 100}
        disabled={path === null}
        accessibilityLabel={label}
        onValueChange={(next) => set(next)}
      />
    </View>
  )
}

export function MobileNativeChatCardDateTime({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const { path, set } = useBinding(component, scope)
  const date = component.enableDate === true
  const time = component.enableTime === true
  const placeholder = date && time ? 'YYYY-MM-DD HH:MM' : time ? 'HH:MM' : 'YYYY-MM-DD'
  const label = labelOf(component, scope)
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={resolveOrcaUiString(component.value, scope)
          .replace('T', ' ')
          .slice(0, placeholder.length)}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        editable={path !== null}
        keyboardType="numbers-and-punctuation"
        onChangeText={(text) => set(date && time ? text.replace(' ', 'T') : text)}
        style={styles.field}
      />
    </View>
  )
}
