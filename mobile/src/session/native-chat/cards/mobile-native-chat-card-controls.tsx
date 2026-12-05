// Cards' interactive components on the phone. Inputs write their binding locally (no model call);
// only a Button tap reaches the agent, as the person's own visible message.

import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { Check as CheckMark, Circle, CircleDot, Square, SquareCheck } from 'lucide-react-native'
import { MobileSlider } from '../../../components/controls/MobileSlider'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { pressedStyle } from '../../../theme/mobile-theme'
import { triggerSelection } from '../../../platform/haptics/haptics'
import type { OrcaUiComponent } from '../../../../../src/shared/native-chat/cards/orca-ui-catalog'
import {
  orcaUiChoiceKey,
  orcaUiSendsAction
} from '../../../../../src/shared/native-chat/cards/orca-ui-action-message'
import {
  orcaUiChoice,
  orcaUiLabel,
  orcaUiSlider,
  orcaUiTypedValue
} from '../../../../../src/shared/native-chat/cards/orca-ui-component-view'
import {
  orcaUiBindingPath,
  orcaUiFailedChecks,
  resolveOrcaUiBoolean,
  resolveOrcaUiString,
  type OrcaUiScope
} from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import { cardStyles } from './mobile-native-chat-card-styles'
import {
  useMobileNativeChatCardRender,
  type MobileNativeChatCardNodeProps
} from './mobile-native-chat-card-state'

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

function MobileNativeChatCardButton({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const render = useMobileNativeChatCardRender()
  const failed = orcaUiFailedChecks(component, scope)
  const label = orcaUiLabel(component, scope, render.components)
  const child = typeof component.child === 'string' ? render.components.get(component.child) : null
  const text = (child?.component === 'Text' ? resolveOrcaUiString(child.text, scope) : '') || label
  // Once one action is tapped the card's actions are spent: the tapped one stays marked and filled.
  const sends = orcaUiSendsAction(component)
  const chosen = sends && render.chosen === orcaUiChoiceKey(component, scope)
  const spent = sends && render.chosen !== null
  const disabled = !render.act || render.sending || failed.length > 0 || spent
  const primary = chosen || (!spent && component.variant === 'primary')
  const colors = useMobileColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={failed[0]}
      accessibilityState={{ disabled, ...(spent ? { selected: chosen } : {}) }}
      disabled={disabled}
      onPress={() => render.act?.(component, scope, text)}
      style={({ pressed }) => [
        styles.button,
        primary && styles.buttonPrimary,
        !spent && component.variant === 'borderless' && styles.buttonBorderless,
        disabled && !chosen && styles.disabled,
        chosen && styles.buttonChosen,
        pressed && pressedStyle
      ]}
    >
      {chosen ? <CheckMark size={14} color={colors.bgBase} /> : null}
      <Text style={[styles.buttonText, primary && styles.buttonTextPrimary]}>{text}</Text>
    </Pressable>
  )
}

function MobileNativeChatCardTextField({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const { path, set } = useBinding(component, scope)
  const [touched, setTouched] = useState(false)
  const errors = touched ? orcaUiFailedChecks(component, scope) : []
  const label = orcaUiLabel(component, scope)
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={resolveOrcaUiString(component.value, scope)}
        placeholder={resolveOrcaUiString(component.placeholder, scope) || undefined}
        placeholderTextColor={colors.textMuted}
        editable={path !== null}
        multiline={component.variant === 'longText'}
        secureTextEntry={component.variant === 'obscured'}
        keyboardType={component.variant === 'number' ? 'decimal-pad' : 'default'}
        onBlur={() => setTouched(true)}
        onChangeText={(text) => set(orcaUiTypedValue(component, text))}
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

function MobileNativeChatCardCheckBox({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const { path, set } = useBinding(component, scope)
  const checked = resolveOrcaUiBoolean(component.value, scope)
  return (
    <Check
      radio={false}
      checked={checked}
      label={orcaUiLabel(component, scope)}
      disabled={path === null}
      onPress={() => set(!checked)}
    />
  )
}

function MobileNativeChatCardChoicePicker({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const { set } = useBinding(component, scope)
  const [filter, setFilter] = useState('')
  const { label, multiple, picked, options, toggle } = orcaUiChoice(component, scope, filter)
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
                  set(toggle(option.value))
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
            onPress={() => set(toggle(option.value))}
          />
        ))
      )}
    </View>
  )
}

function MobileNativeChatCardSlider({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const { path, set } = useBinding(component, scope)
  const { label, min, max, step, value } = orcaUiSlider(component, scope)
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
        step={step}
        disabled={path === null}
        accessibilityLabel={orcaUiLabel(component, scope)}
        onValueChange={(next) => set(next)}
      />
    </View>
  )
}

function MobileNativeChatCardDateTime({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const { path, set } = useBinding(component, scope)
  const date = component.enableDate === true
  const time = component.enableTime === true
  const placeholder = date && time ? 'YYYY-MM-DD HH:MM' : time ? 'HH:MM' : 'YYYY-MM-DD'
  const label = orcaUiLabel(component, scope)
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

export const MOBILE_NATIVE_CHAT_CARD_CONTROLS = {
  Button: MobileNativeChatCardButton,
  TextField: MobileNativeChatCardTextField,
  CheckBox: MobileNativeChatCardCheckBox,
  ChoicePicker: MobileNativeChatCardChoicePicker,
  Slider: MobileNativeChatCardSlider,
  DateTimeInput: MobileNativeChatCardDateTime
}
