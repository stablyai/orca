import { ActivityIndicator, Pressable } from 'react-native'
import { Check, CircleAlert, Copy, ExternalLink } from 'lucide-react-native'
import { agentCliManualUpdate } from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateHostRow } from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { AGENT_CLI_PRODUCT_NAMES } from '../../../../../src/shared/agent-launch/installation/agent-cli-product-names'
import { ListRow } from '../../../components/list/ListGroup'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { MobileBotTextButton } from '../../../bots/core/MobileBotTextButton'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

/** One agent CLI on the computer: what's out, its update as it runs, or how to update it by hand. */
export function HostAgentCliUpdateRow(props: {
  row: AgentCliUpdateHostRow
  /** The version it reached on this visit, once updated. */
  updatedTo: string | undefined
  online: boolean
  onUpdate: () => void
  copiedCommand: string | undefined
  onCopy: (command: string) => void
  onOpenFailure: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { row } = props
  const product = AGENT_CLI_PRODUCT_NAMES[row.agent]
  const leading = <MobileAgentIcon agentId={row.agent} size={20} />
  if (props.updatedTo !== undefined) {
    return (
      <ListRow
        title={product}
        leading={leading}
        subtitle={
          props.updatedTo
            ? t('host.updates.updatedTo', 'Updated to {{version}}', { version: props.updatedTo })
            : t('host.updates.updated', 'Updated')
        }
        accessory={<Check size={17} color={colors.textSecondary} strokeWidth={2.2} />}
      />
    )
  }
  const run = row.run
  if (run?.phase === 'running' || run?.phase === 'queued') {
    return (
      <ListRow
        title={product}
        leading={leading}
        subtitle={
          run.phase === 'running'
            ? t('host.updates.updating', 'Updating…')
            : t('host.updates.queued', 'Queued')
        }
        accessory={
          run.phase === 'running' ? (
            <ActivityIndicator size="small" color={colors.textSecondary} />
          ) : undefined
        }
      />
    )
  }
  const update = row.update
  const manual = update ? agentCliManualUpdate(update) : null
  if (run?.phase === 'failed') {
    if (manual && 'message' in manual) {
      return (
        <ListRow
          title={product}
          leading={leading}
          subtitle={manual.message}
          subtitleLines={6}
          onPress={props.onOpenFailure}
          accessory={<CircleAlert size={17} color={colors.statusRed} strokeWidth={2.2} />}
        />
      )
    }
    return (
      <ListRow
        title={product}
        leading={leading}
        subtitle={t('host.updates.updateFailed', 'Update failed')}
        subtitleColor={colors.statusRed}
        onPress={props.onOpenFailure}
        accessory={
          update?.runnable ? (
            <MobileBotTextButton
              accent
              label={t('host.updates.tryAgain', 'Try again')}
              disabled={!props.online}
              onPress={props.onUpdate}
            />
          ) : undefined
        }
      />
    )
  }
  if (!update) {
    return null
  }
  if (manual && 'message' in manual) {
    return <ListRow title={product} leading={leading} subtitle={manual.message} subtitleLines={6} />
  }
  if (manual && 'url' in manual) {
    const page = `${t('host.updates.updateInstructions', 'Update instructions:')} ${manual.url}`
    return (
      <ListRow
        title={product}
        leading={leading}
        subtitle={page}
        subtitleLines={4}
        onPress={() => void openExternalLink(manual.url)}
        accessibilityRole="link"
        accessibilityLabel={page}
        accessory={<ExternalLink size={17} color={colors.textSecondary} />}
      />
    )
  }
  if (manual) {
    const { command } = manual
    const copied = command === props.copiedCommand
    const CopyIcon = copied ? Check : Copy
    // People read a command before they run it, so it wraps instead of truncating.
    return (
      <ListRow
        title={product}
        leading={leading}
        subtitle={command}
        subtitleMono
        subtitleLines={4}
        onPress={() => props.onCopy(command)}
        accessibilityLabel={
          copied
            ? t('common.copied', 'Copied')
            : t('host.updates.copyCommand', 'Copy {{command}}', { command })
        }
        accessory={
          <Pressable hitSlop={8} onPress={() => props.onCopy(command)}>
            <CopyIcon size={17} color={colors.textSecondary} />
          </Pressable>
        }
      />
    )
  }
  const versions = t('host.updates.versions', '{{installed}} → {{latest}}', {
    installed: update.installedVersion,
    latest: update.latestVersion
  })
  const models = update.models?.map((model) => model.name).join(', ')
  return (
    <ListRow
      title={product}
      leading={leading}
      subtitle={
        models
          ? t('host.updates.addsModels', '{{versions}} · adds {{models}}', { versions, models })
          : versions
      }
      value={t('host.updates.update', 'Update')}
      valueColor={colors.accentBlue}
      disabled={!props.online}
      onPress={props.onUpdate}
    />
  )
}
