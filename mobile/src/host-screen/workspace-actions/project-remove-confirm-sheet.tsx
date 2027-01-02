import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { hostScreenStylesSheet } from '../host-screen-styles'

/** Desktop's Remove project confirm: Orca forgets the project on that computer; its files stay. */
export function ProjectRemoveConfirmSheet(props: {
  projectName: string
  hostName: string
  /** The server's capabilities are still being read, so whether it can remove is not known yet. */
  waiting?: boolean
  onCancel: () => void
  onRemove: () => void
}) {
  const styles = useThemedStyles(hostScreenStylesSheet)
  const { projectName, hostName, waiting = false, onCancel, onRemove } = props
  const t = useMobileTranslation()
  return (
    <View>
      <View style={styles.confirmContent}>
        <Text style={styles.confirmTitle}>
          {t('hostScreen.removeProject.title', 'Remove {{name}}?', { name: projectName })}
        </Text>
        <Text style={styles.confirmMessage}>
          {t(
            'hostScreen.removeProject.message',
            'Removes this project from Orca on {{host}}. Its open terminals are closed.',
            { host: hostName }
          )}
        </Text>
        <Text style={styles.confirmDetail}>
          {t(
            'hostScreen.removeProject.filesNote',
            'Files stay on disk, so you can add it again later.'
          )}
        </Text>
      </View>
      <View style={styles.confirmButtons}>
        <Pressable
          style={({ pressed }) => [
            styles.confirmBtn,
            styles.confirmBtnCancel,
            pressed && styles.confirmBtnPressed
          ]}
          onPress={onCancel}
        >
          <Text style={styles.confirmBtnCancelText}>{t('common.cancel', 'Cancel')}</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [
            styles.confirmBtn,
            styles.confirmBtnDestructive,
            pressed && styles.confirmBtnPressed,
            waiting && styles.confirmBtnDisabled
          ]}
          disabled={waiting}
          accessibilityRole="button"
          accessibilityState={{ disabled: waiting }}
          onPress={onRemove}
        >
          <Text style={styles.confirmBtnDestructiveText}>{t('common.remove', 'Remove')}</Text>
        </Pressable>
      </View>
    </View>
  )
}
