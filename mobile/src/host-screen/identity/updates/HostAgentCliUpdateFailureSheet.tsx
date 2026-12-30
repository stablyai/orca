import { Pressable, ScrollView, Text, View } from 'react-native'
import { Check, Copy } from 'lucide-react-native'
import type { AgentCliUpdateAgent } from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateHostRow } from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { AGENT_CLI_PRODUCT_NAMES } from '../../../../../src/shared/agent-launch/installation/agent-cli-product-names'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'
import { ListGroup } from '../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

export type HostAgentCliUpdateFailure = {
  agent: AgentCliUpdateAgent
  output: string
  command?: string
  recovery: 'manual' | 'retry' | null
}

export function hostAgentCliUpdateFailure(
  row: AgentCliUpdateHostRow | undefined
): HostAgentCliUpdateFailure | null {
  return row?.run?.phase === 'failed'
    ? {
        agent: row.agent,
        output: row.run.output,
        ...(row.run.command ? { command: row.run.command } : {}),
        recovery: !row.update ? null : row.update.runnable ? 'retry' : 'manual'
      }
    : null
}

/** What an agent CLI update ran on the computer and what it printed, with one way forward. */
export function HostAgentCliUpdateFailureSheet(props: {
  failure: HostAgentCliUpdateFailure | null
  hostName: string
  online: boolean
  onClose: () => void
  onAfterClose?: () => void
  copiedCommand: string | undefined
  onCopy: (command: string) => void
  onTryAgain: (agent: AgentCliUpdateAgent) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { failure } = props
  const copied = props.copiedCommand === failure?.command
  const CopyIcon = copied ? Check : Copy
  return (
    <BottomDrawer
      visible={failure !== null}
      onClose={props.onClose}
      onAfterClose={props.onAfterClose}
    >
      {failure ? (
        <View>
          <SheetHeader
            title={t('host.updates.cliFailedTitle', '{{product}} update failed', {
              product: AGENT_CLI_PRODUCT_NAMES[failure.agent]
            })}
            subtitle={props.hostName}
            leading={{ label: t('common.close', 'Close'), onPress: props.onClose }}
          />
          {failure.command ? (
            <ListGroup>
              <Pressable
                style={({ pressed }) => [styles.command, pressed && pressedStyle]}
                onPress={() => props.onCopy(failure.command ?? '')}
                accessibilityRole="button"
                accessibilityLabel={
                  copied
                    ? t('common.copied', 'Copied')
                    : t('host.updates.copyCommand', 'Copy {{command}}', {
                        command: failure.command
                      })
                }
              >
                <Text style={styles.commandText}>{failure.command}</Text>
                <CopyIcon size={17} color={colors.textSecondary} />
              </Pressable>
            </ListGroup>
          ) : null}
          <ScrollView style={styles.output} contentContainerStyle={styles.outputContent}>
            <Text style={styles.outputText} selectable>
              {failure.output.trim() ||
                t('host.updates.printedNothing', 'The command printed nothing.')}
            </Text>
          </ScrollView>
          <Text style={styles.help}>
            {failure.recovery === 'manual'
              ? t(
                  'host.updates.cliManualHelp',
                  'These details are from the failed update. For the current installation, follow the instructions in Updates.'
                )
              : failure.recovery === 'retry'
                ? t(
                    'host.updates.cliFailedHelp',
                    'These details are from the failed update. Select “Try again” to update the current installation.'
                  )
                : t('host.updates.failedGone', 'The computer no longer offers this update.')}
          </Text>
          {failure.recovery === 'retry' ? (
            <View style={styles.footer}>
              <SheetPrimaryButton
                label={t('host.updates.tryAgain', 'Try again')}
                disabled={!props.online}
                onPress={() => props.onTryAgain(failure.agent)}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  command: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 48,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  commandText: {
    flex: 1,
    fontFamily: typography.monoFamily,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textPrimary
  },
  output: {
    maxHeight: 260,
    marginTop: spacing.md,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  outputContent: { padding: spacing.lg },
  outputText: {
    fontFamily: typography.monoFamily,
    fontSize: 12,
    lineHeight: 17,
    color: colors.textSecondary
  },
  help: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textSecondary
  },
  footer: { marginTop: spacing.lg }
}))
