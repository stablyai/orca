import { useEffect, useEffectEvent, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native'
import { Check, CircleAlert, Copy, ExternalLink } from 'lucide-react-native'
import {
  agentCliManualUpdate,
  type AgentCliUpdateAgent
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateHostRow } from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { AGENT_CLI_PRODUCT_NAMES } from '../../../../../src/shared/agent-launch/installation/agent-cli-product-names'
import { ListRow } from '../../../components/list/ListGroup'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { MobileBotTextButton } from '../../../bots/core/MobileBotTextButton'
import { useAccessibilityAnnouncer } from '../../../platform/accessibility/accessibility-announcer'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { spacing, type as textType } from '../../../theme/mobile-theme'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { checkHostAgentCliUpdates, dismissHostAgentCliOutcome } from './host-agent-cli-updates'
import type { HostAgentCliUpdates } from './host-agent-cli-updates-state'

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
        accessibilityLabel={t('host.updates.cliFailedTitle', '{{product}} update failed', {
          product
        })}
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

export function HostAgentCliUnknownOutcome({
  agent,
  state,
  hostId,
  client
}: {
  agent: AgentCliUpdateAgent
  state: HostAgentCliUpdates
  hostId: string
  client: RpcClient | null
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const product = AGENT_CLI_PRODUCT_NAMES[agent]
  const announce = useAccessibilityAnnouncer()
  const [checking, setChecking] = useState(false)
  const [completed, setCompleted] = useState(0)
  const [live, setLive] = useState(false)
  const version =
    state.updates.find((update) => update.agent === agent)?.installedVersion ??
    state.channelLags?.find((lag) => lag.agent === agent)?.installedVersion
  const result =
    !state.checkFailed && version
      ? t('host.updates.installedVersion', 'Installed version: {{version}}', { version })
      : !state.checkFailed && state.current?.includes(agent)
        ? t('host.updates.installCurrent', 'The current installation is up to date.')
        : t('host.updates.versionUnavailable', 'Couldn’t verify the installed version.')

  const checkVersion = async () => {
    if (!client) {
      return
    }
    setChecking(true)
    setLive(false)
    await checkHostAgentCliUpdates(hostId, client, { force: true })
    setCompleted((count) => count + 1)
    setChecking(false)
  }

  // Read the latest result, but speak only on completion of a user's check.
  const announceResult = useEffectEvent(() => announce(result))
  useEffect(() => {
    if (!completed || checking || Platform.OS === 'android') {
      return
    }
    let active = true
    void announceResult().then((spoken) => {
      if (active && !spoken) {
        setLive(true)
      }
    })
    return () => {
      active = false
    }
  }, [completed, checking])
  const check = t('host.updates.checkVersion', 'Check version')
  const dismiss = t('host.updates.dismiss', 'Dismiss')
  return (
    <ListRow
      title={product}
      leading={<MobileAgentIcon agentId={agent} size={20} />}
      leadingAlign="firstLine"
      subtitle={t('host.updates.outcomeUnknown', 'Update outcome unknown')}
      subtitleColor={colors.statusAmberText}
      subtitleLines={4}
      detail={
        <>
          {completed > 0 && !checking ? (
            <Text
              accessibilityLiveRegion={Platform.OS === 'android' || live ? 'polite' : 'none'}
              style={[textType.rowSubtitle, { color: colors.textSecondary }]}
            >
              {result}
            </Text>
          ) : null}
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: spacing.sm
            }}
          >
            <MobileBotTextButton
              accent
              label={check}
              accessibilityLabel={`${check}, ${product}`}
              disabled={!client || checking}
              onPress={() => void checkVersion()}
            />
            {checking ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
            <MobileBotTextButton
              label={dismiss}
              accessibilityLabel={`${dismiss}, ${product}`}
              onPress={() => dismissHostAgentCliOutcome(hostId, agent)}
            />
          </View>
        </>
      }
    />
  )
}
