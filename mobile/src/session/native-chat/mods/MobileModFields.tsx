import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import type {
  ModPaneNode,
  ModPanePress
} from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { FieldTextInput } from '../../../components/composer-input/FieldTextInput'
import { PickerModal } from '../../../components/sheets/PickerModal'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { feedback, pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileModAct } from './mobile-mod-site-store'
import { FIELD_LINE_HEIGHT, stylesSheet } from './mobile-mod-styles'

const CHANGE_DELAY_MS = 300

type FieldTarget = { press: ModPanePress | null; paneId: string; act: MobileModAct }

function sendInput(
  { press, paneId, act }: FieldTarget,
  kind: 'change' | 'submit',
  value: string
): void {
  if (press) {
    void act({ action: 'input', ...press, paneId, kind, value })
  }
}

export function MobileModInput({
  node,
  inRow,
  paneId,
  act
}: {
  node: Extract<ModPaneNode, { kind: 'input' }>
  inRow: boolean
  paneId: string
  act: MobileModAct
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { press, rows } = node
  const [draft, setDraft] = useState(node.value)
  const drawnValue = useRef(node.value)
  // Handles change with every draw: a change sent late goes with the newest one.
  const latest = useRef<FieldTarget>({ press, paneId, act })
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; value: string } | null>(null)
  const takePending = useRef((): string | null => {
    const waiting = pending.current
    pending.current = null
    if (waiting) {
      clearTimeout(waiting.timer)
    }
    return waiting?.value ?? null
  }).current
  useEffect(() => {
    latest.current = { press, paneId, act }
  })
  // The person's typing stands until the agent draws another value.
  useEffect(() => {
    if (node.value !== drawnValue.current) {
      drawnValue.current = node.value
      takePending()
      setDraft(node.value)
    }
  }, [node.value, takePending])
  // A change still waiting when the field goes is sent, not lost.
  useEffect(
    () => () => {
      const value = takePending()
      if (value !== null) {
        sendInput(latest.current, 'change', value)
      }
    },
    [takePending]
  )
  const change = (value: string): void => {
    setDraft(value)
    takePending()
    const timer = setTimeout(() => {
      pending.current = null
      sendInput(latest.current, 'change', value)
    }, CHANGE_DELAY_MS)
    pending.current = { timer, value }
  }
  const submit = (): void => {
    takePending()
    sendInput(latest.current, 'submit', draft)
  }
  const disabled = press === null
  return (
    <View style={[styles.field, inRow && styles.inRow]}>
      {node.label ? <Text style={styles.fieldLabel}>{node.label}</Text> : null}
      <View style={styles.fieldRow}>
        <FieldTextInput
          value={draft}
          editable={!disabled}
          placeholder={node.placeholder ?? undefined}
          accessibilityLabel={node.label ?? node.placeholder ?? node.key}
          multiline={rows > 1}
          numberOfLines={rows > 1 ? rows : undefined}
          onChangeText={change}
          onSubmitEditing={rows > 1 ? undefined : submit}
          style={[
            styles.input,
            rows > 1 && [
              styles.inputLines,
              { minHeight: Math.min(rows, 6) * FIELD_LINE_HEIGHT + 20 }
            ]
          ]}
        />
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={submit}
          style={({ pressed }) => [
            styles.button,
            styles.outline,
            disabled && { opacity: feedback.disabledOpacity },
            pressed && pressedStyle
          ]}
        >
          <Text style={styles.buttonLabel} numberOfLines={1}>
            {node.submitLabel ?? t('chat.modPanes.submit', 'Submit')}
          </Text>
        </Pressable>
      </View>
    </View>
  )
}

export function MobileModSelect({
  node,
  inRow,
  paneId,
  act
}: {
  node: Extract<ModPaneNode, { kind: 'select' }>
  inRow: boolean
  paneId: string
  act: MobileModAct
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState(node.value)
  useEffect(() => setPicked(node.value), [node.value])
  const { press, label, options } = node
  const shown = options.find((option) => option.value === picked)?.label ?? picked ?? ''
  return (
    <View style={[styles.field, inRow && styles.inRow]}>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[label, shown].filter(Boolean).join(': ') || node.key}
        disabled={press === null}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [
          styles.button,
          styles.outline,
          styles.select,
          press === null && { opacity: feedback.disabledOpacity },
          pressed && pressedStyle
        ]}
      >
        <Text style={[styles.buttonLabel, styles.selectLabel]} numberOfLines={1}>
          {shown}
        </Text>
        <ChevronDown size={16} color={colors.textMuted} />
      </Pressable>
      <PickerModal
        visible={open}
        title={label ?? ''}
        options={options}
        selected={picked ?? ''}
        onClose={() => setOpen(false)}
        onSelect={(value) => {
          setPicked(value)
          if (press) {
            void act({ action: 'select', ...press, paneId, value })
          }
        }}
      />
    </View>
  )
}
