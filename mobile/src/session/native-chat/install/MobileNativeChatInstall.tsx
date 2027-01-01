import { Text, View } from 'react-native'
import { Download, ExternalLink, TriangleAlert } from 'lucide-react-native'
import { MobilePendingButton } from '../../../components/controls/MobilePendingButton'
import { LoadingSpinner } from '../../../components/feedback/LoadingSpinner'
import { MobileStateView } from '../../../components/feedback/MobileStateView'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileAgentInstall } from './use-mobile-agent-install'

/** The composer keeps its words but takes and sends none until the agent is there. */
export const mobileInstallComposerLock = (install: MobileAgentInstall | null) =>
  install ? { disabled: true, fieldLocked: true, onMicPress: undefined } : {}

/** The empty chat's view while its agent is missing. */
export function MobileNativeChatInstallHero({ install }: { install: MobileAgentInstall }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { card } = install
  return (
    <MobileStateView
      iconElement={<InstallTile install={install} large />}
      title={card.title}
      message={card.detail}
      liveRegion="polite"
    >
      <View style={styles.heroActions}>
        {card.working ? <LoadingSpinner size={16} color={colors.textPrimary} /> : null}
        <InstallButton install={install} large />
        {card.hint ? <Text style={styles.hint}>{card.hint}</Text> : null}
      </View>
    </MobileStateView>
  )
}

/** The same above the message box of a chat with messages. */
export function MobileNativeChatInstallStrip({
  install,
  emptyChat
}: {
  install: MobileAgentInstall | null
  emptyChat: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  if (!install || emptyChat) {
    return null
  }
  const { card } = install
  return (
    <View style={styles.strip}>
      <InstallTile install={install} large={false} />
      <View style={styles.stripText}>
        <View accessibilityLiveRegion="polite" aria-live="polite">
          <Text style={styles.stripTitle}>{card.stripTitle}</Text>
          {card.stripDetail ? <Text style={styles.stripDetail}>{card.stripDetail}</Text> : null}
        </View>
      </View>
      {card.working ? <LoadingSpinner size={16} color={colors.textPrimary} /> : null}
      <InstallButton install={install} large={false} />
    </View>
  )
}

function InstallTile({ install, large }: { install: MobileAgentInstall; large: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { failed } = install.card
  return (
    <View style={[styles.tile, !large && styles.tileSmall, failed && styles.tileFailed]}>
      {failed ? (
        <TriangleAlert size={large ? 24 : 18} color={colors.statusAmberText} strokeWidth={2} />
      ) : (
        <MobileAgentIcon agentId={install.agent} size={large ? 28 : 22} />
      )}
    </View>
  )
}

function InstallButton({ install, large }: { install: MobileAgentInstall; large: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { action, failed } = install.card
  if (!action) {
    return null
  }
  const ink = colors.bgBase
  const Icon = action.kind === 'website' ? ExternalLink : Download
  return (
    <MobilePendingButton
      label={large ? action.label : action.short}
      icon={failed ? undefined : <Icon size={17} color={ink} strokeWidth={2} />}
      style={[styles.button, !large && styles.buttonSmall]}
      labelStyle={[styles.buttonLabel, { color: ink }]}
      spinnerColor={ink}
      pending={install.busy}
      onPress={install.act}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  heroActions: { alignItems: 'center', gap: spacing.md },
  hint: { ...type.meta, color: colors.textSecondary, textAlign: 'center' },
  tile: {
    width: 56,
    height: 56,
    borderRadius: 16,
    marginBottom: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.composerBorder,
    backgroundColor: colors.bgRaised
  },
  tileSmall: { width: 40, height: 40, borderRadius: 12, marginBottom: 0 },
  tileFailed: { borderColor: colors.statusAmberTint, backgroundColor: colors.statusAmberTint },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.composerBorder,
    backgroundColor: colors.composerSurface
  },
  stripText: { flex: 1, minWidth: 0 },
  stripTitle: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: colors.textPrimary },
  stripDetail: { fontSize: 13, lineHeight: 17, color: colors.textSecondary },
  button: {
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.textPrimary
  },
  buttonSmall: { minHeight: 38, paddingHorizontal: 12, gap: 6 },
  buttonLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600' }
}))
