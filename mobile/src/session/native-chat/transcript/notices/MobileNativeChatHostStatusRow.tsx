import { useId, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { AlertTriangle, CircleCheck } from '../../../../components/icons/app-icons'
import type { AgentSessionHostStatusPresentation } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { useHostAgentCliUpdates } from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MONO_SIZE, TEXT_SIZE, scaledType } from '../messages/mobile-native-chat-message-styles'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'
import { nativeChatHostStatusCopy } from './native-chat-notice-copy'
import { MobileNativeChatNoticeDisclosure } from './MobileNativeChatNoticeDisclosure'

export function MobileNativeChatHostStatusRow({
  presentation,
  tone,
  fontScale,
  names,
  onLongPress
}: {
  presentation: AgentSessionHostStatusPresentation
  tone: string | undefined
  fontScale: number
  names: MobileNativeChatNoticeView
  onLongPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  if (tone === 'warning') {
    return (
      <MobileNativeChatWarningHostStatusCard
        presentation={presentation}
        fontScale={fontScale}
        names={names}
        onLongPress={onLongPress}
      />
    )
  }
  return (
    <Text
      selectable={INLINE_TEXT_SELECTION}
      style={[styles.faint, scaledType(TEXT_SIZE, fontScale)]}
    >
      {nativeChatHostStatusCopy(t)[presentation]}
    </Text>
  )
}

function MobileNativeChatWarningHostStatusCard({
  presentation,
  fontScale,
  names,
  onLongPress
}: {
  presentation: AgentSessionHostStatusPresentation
  fontScale: number
  names: MobileNativeChatNoticeView
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  if (presentation === 'antigravity-outdated' && names.cliUpdate?.kind === 'rpc') {
    return (
      <MobileNativeChatAntigravityUpdateCard
        cliUpdate={names.cliUpdate}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    )
  }
  const runInTerminal = presentation === 'antigravity-outdated' ? names.onRunInTerminal : undefined
  const online = names.cliUpdate ? names.cliUpdate.online : true
  return (
    <WarningCardFrame
      fontScale={fontScale}
      muted={false}
      text={nativeChatHostStatusCopy(t)[presentation]}
      action={
        runInTerminal
          ? {
              label: t('host.updates.update', 'Update'),
              busy: false,
              disabled: !online,
              onPress: () => runInTerminal('agy update')
            }
          : null
      }
    />
  )
}

function MobileNativeChatAntigravityUpdateCard({
  cliUpdate,
  fontScale,
  onLongPress
}: {
  cliUpdate: Extract<NonNullable<MobileNativeChatNoticeView['cliUpdate']>, { kind: 'rpc' }>
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const toolStyles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const detailId = useId()
  const state = useHostAgentCliUpdates(cliUpdate.hostId)
  const updated = state.updated?.antigravity === true
  const run = state.runs.antigravity
  const busy = run?.phase === 'running' || run?.phase === 'queued'
  const failed = run?.phase === 'failed'
  const failureOutput = failed && run.output.trim() ? run.output : null
  const text = updated
    ? t(
        'chat.hostStatus.antigravityUpdated',
        'Antigravity CLI updated. Start a new chat to use the new version.'
      )
    : nativeChatHostStatusCopy(t)['antigravity-outdated']
  const label =
    run?.phase === 'running'
      ? t('host.updates.updating', 'Updating…')
      : run?.phase === 'queued'
        ? t('host.updates.queued', 'Queued')
        : failed
          ? t('host.updates.tryAgain', 'Try again')
          : t('host.updates.update', 'Update')
  return (
    <WarningCardFrame
      fontScale={fontScale}
      muted={updated}
      text={text}
      statusLine={failed ? t('host.updates.updateFailed', 'Update failed') : null}
      action={
        updated
          ? null
          : {
              label,
              busy,
              disabled: !cliUpdate.online || !cliUpdate.ready,
              onPress: () => void cliUpdate.run('antigravity')
            }
      }
      details={
        failureOutput ? (
          <View>
            <MobileNativeChatNoticeDisclosure
              summary={t('pullRequest.markdownBlocks.details', 'Details')}
              expanded={expanded}
              fontScale={fontScale}
              onPress={() => setExpanded((open) => !open)}
              onLongPress={onLongPress}
            />
            {expanded ? (
              <MobileNativeChatOwnedScrollView
                positionKey={detailId}
                style={[toolStyles.codeBox, toolStyles.codeScroll]}
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
              >
                <Text
                  selectable={INLINE_TEXT_SELECTION}
                  style={[toolStyles.codeText, scaledType(MONO_SIZE, fontScale)]}
                >
                  {failureOutput}
                </Text>
              </MobileNativeChatOwnedScrollView>
            ) : null}
          </View>
        ) : null
      }
    />
  )
}

function WarningCardFrame({
  fontScale,
  muted,
  text,
  statusLine = null,
  action,
  details = null
}: {
  fontScale: number
  muted: boolean
  text: string
  statusLine?: string | null
  action: { label: string; busy: boolean; disabled: boolean; onPress: () => void } | null
  details?: React.JSX.Element | null
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const Icon = muted ? CircleCheck : AlertTriangle
  const toneColor = muted ? colors.textMuted : colors.statusAmber
  return (
    <View style={muted ? styles.toneCard : [styles.card, styles.toneCard]}>
      <Icon
        size={16 * fontScale}
        color={muted ? colors.statusGreen : toneColor}
        strokeWidth={2}
        style={styles.toneIcon}
      />
      <View style={styles.toneText}>
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.line, scaledType(TEXT_SIZE, fontScale), { color: toneColor }]}
        >
          {text}
        </Text>
        {statusLine ? (
          <Text
            selectable={INLINE_TEXT_SELECTION}
            style={[
              styles.statusLine,
              scaledType(TEXT_SIZE, fontScale),
              { color: colors.statusRed }
            ]}
          >
            {statusLine}
          </Text>
        ) : null}
        {action ? (
          <View style={styles.action}>
            <SheetPrimaryButton
              label={action.label}
              size="compact"
              busy={action.busy}
              disabled={action.disabled}
              onPress={action.onPress}
            />
          </View>
        ) : null}
        {details}
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  faint: { color: colors.textMuted },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    backgroundColor: colors.chatPanel,
    padding: spacing.md,
    gap: spacing.sm
  },
  toneCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm
  },
  toneIcon: {
    marginTop: 2
  },
  toneText: {
    flex: 1
  },
  line: {
    color: colors.textPrimary
  },
  statusLine: {
    marginTop: spacing.xs
  },
  action: {
    alignSelf: 'flex-start',
    marginTop: spacing.sm
  }
}))
