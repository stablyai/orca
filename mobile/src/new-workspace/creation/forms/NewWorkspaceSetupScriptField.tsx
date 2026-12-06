import { StyleSheet } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { triggerSelection } from '../../../platform/haptics/haptics'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import { CheckGlyph } from '../../../ui/glyphs'
import { Icon } from '../../../ui/icon'
import { MotionSurface, Pressable, View } from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { Switch } from '../../../ui/components/Switch'
import { Text } from '../../../ui/components/Text'
import type { SetupRunPolicy } from './new-worktree-modal-types'

export function NewWorkspaceSetupScriptField({
  command,
  source,
  runPolicy,
  decision,
  runSetup,
  onDecisionChange,
  onRunSetupChange,
  waitForSetup,
  onWaitForSetupChange
}: {
  command: string
  source: string | null
  runPolicy: SetupRunPolicy
  decision: Exclude<WorkspaceCreateSetupDecision, 'inherit'> | null
  runSetup: boolean
  onDecisionChange: (decision: Exclude<WorkspaceCreateSetupDecision, 'inherit'>) => void
  onRunSetupChange: (run: boolean) => void
  /** Null hides the switch: the host reports no setup script an agent could wait for. */
  waitForSetup: boolean | null
  onWaitForSetupChange: (wait: boolean) => void
}) {
  const t = useMobileTranslation()
  const runLabel = t('components.newWorkspaceSetupScriptField.runSetup', 'Run setup')
  const waitLabel = t(
    'components.newWorkspaceSetupScriptField.startAgentAfterSetup',
    'Start agent after setup'
  )
  const setupRuns = runPolicy === 'ask' ? decision === 'run' : runSetup
  // Waiting only means something when setup runs.
  const showWait = waitForSetup !== null && setupRuns
  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="footnote" tone="muted">
          {t('components.newWorkspaceSetupScriptField.label', 'Setup script')}
        </Text>
        {source === 'orca.yaml' ? (
          <Text variant="footnote" tone="muted">
            orca.yaml
          </Text>
        ) : null}
      </View>
      <View className="overflow-hidden rounded-lg bg-card">
        {runPolicy === 'ask' ? (
          <>
            <SetupRow
              title={runLabel}
              command={command}
              selected={decision === 'run'}
              onPress={() => onDecisionChange('run')}
              accessibilityLabel={`${runLabel}, ${command}`}
              separator
            />
            <SetupRow
              title={t('components.newWorkspaceSetupScriptField.skip', 'Skip')}
              selected={decision === 'skip'}
              onPress={() => onDecisionChange('skip')}
              separator={showWait}
            />
          </>
        ) : (
          <SetupRow
            title={runLabel}
            command={command}
            toggle={{ value: runSetup, onValueChange: onRunSetupChange }}
            separator={showWait}
          />
        )}
        {showWait ? (
          <SetupRow
            title={waitLabel}
            toggle={{ value: waitForSetup, onValueChange: onWaitForSetupChange }}
          />
        ) : null}
      </View>
    </View>
  )
}

// ListRow's anatomy, but the title wraps and the command shows in full in mono: it is what runs.
function SetupRow({
  title,
  command,
  selected,
  toggle,
  onPress,
  accessibilityLabel,
  separator = false
}: {
  title: string
  command?: string
  selected?: boolean
  toggle?: { value: boolean; onValueChange: (value: boolean) => void }
  onPress?: () => void
  accessibilityLabel?: string
  separator?: boolean
}) {
  const colors = useUiColors()
  // As ListRow: the whole row toggles its switch.
  const onRowPress = onPress
    ? () => {
        // Picking a new option ticks; re-tapping the picked one doesn't.
        if (selected === false) {
          triggerSelection()
        }
        onPress()
      }
    : toggle
      ? () => toggle.onValueChange(!toggle.value)
      : undefined
  const content = (pressed: boolean) => (
    <MotionSurface
      className="min-h-11 flex-row items-center gap-3 px-4 py-3"
      style={pressFillStyle(pressed, colors.fillPressed)}
    >
      <View className="min-w-0 flex-1">
        <Text variant={command === undefined ? 'body' : 'headline'}>{title}</Text>
        {command !== undefined ? (
          <Text variant="mono" tone="muted">
            {command}
          </Text>
        ) : null}
      </View>
      {toggle ? (
        <Switch
          value={toggle.value}
          onValueChange={toggle.onValueChange}
          accessibilityLabel={title}
        />
      ) : null}
      {selected ? <Icon icon={CheckGlyph} size={20} color={colors.brandText} /> : null}
      {separator ? (
        <View
          pointerEvents="none"
          className="absolute right-0 bottom-0 left-4 bg-separator"
          style={{ height: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </MotionSurface>
  )
  if (onRowPress === undefined) {
    return content(false)
  }
  return (
    <Pressable
      accessibilityRole={toggle ? 'switch' : selected === undefined ? 'button' : 'radio'}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ selected, checked: toggle?.value ?? selected }}
      onPress={onRowPress}
    >
      {({ pressed }) => content(pressed)}
    </Pressable>
  )
}
