import { Pressable, ScrollView, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import type { LauncherBoxModel } from './LauncherBox'
import { launcherStylesSheet } from './launcher-styles'

/** Whether to run the project's setup script, answered before Start. */
export function LauncherSetupAsk({
  ask,
  locked
}: {
  ask: NonNullable<LauncherBoxModel['setupAsk']>
  locked: boolean
}) {
  const styles = useThemedStyles(launcherStylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.ask}>
      <View style={styles.askCopy}>
        <Text style={styles.askTitle}>
          {t('newWorkspace.launcher.setupAsk', 'Run the setup script?')}
        </Text>
        {/* In full: this is what runs on the computer. A long one scrolls, so the task keeps its room. */}
        <ScrollView style={styles.askCommandFrame} nestedScrollEnabled>
          <Text style={styles.askCommand}>{ask.command}</Text>
        </ScrollView>
      </View>
      <View style={styles.askChoices}>
        {(['run', 'skip'] as const).map((decision) => {
          const picked = ask.decision === decision
          const label =
            decision === 'run'
              ? t('newWorkspace.launcher.setupRun', 'Run')
              : t('newWorkspace.launcher.setupSkip', 'Skip')
          return (
            <Pressable
              key={decision}
              style={({ pressed }) => [styles.askTarget, pressed && styles.pressed]}
              accessibilityRole="radio"
              accessibilityState={{ checked: picked }}
              aria-checked={picked}
              accessibilityLabel={label}
              disabled={locked}
              onPress={() => ask.onDecide(decision)}
            >
              <View style={[styles.askChoice, picked && styles.askChoicePicked]}>
                <Text style={[styles.askChoiceText, picked && styles.askChoiceTextPicked]}>
                  {label}
                </Text>
              </View>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}
