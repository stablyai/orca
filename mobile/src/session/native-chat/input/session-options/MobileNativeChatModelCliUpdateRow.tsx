import { useState, type ComponentProps } from 'react'
import { ActivityIndicator } from 'react-native'
import { AGENT_CLI_PRODUCT_NAMES } from '../../../../../../src/shared/agent-launch/installation/agent-cli-product-names'
import {
  modelCliSwitchTarget,
  modelCliUpdateAction,
  type ModelCliUpdateFacts,
  type ResolvedModelCliUpdatePrompt
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-model-cli-update'
import { MobileBotTextButton } from '../../../../bots/core/MobileBotTextButton'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** Under a model list: the models a newer CLI would bring, and what the person can do about it. */
export function MobileNativeChatModelCliUpdateRow(props: {
  match: ResolvedModelCliUpdatePrompt
  facts: ModelCliUpdateFacts
  /** The computer the CLI is on. */
  hostName: string
  online: boolean
  /** The facts hold on this connection, so they may be acted on. */
  confirmed: boolean
  retryable: boolean
  copiedText: string | undefined
  onStart: () => void
  onCopy: (command: string) => void
  onOpenFailure: () => void
}): React.JSX.Element {
  const { match, facts, confirmed, copiedText } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  // Where to run it stays readable after the copy's short feedback ends.
  const [copied, setCopied] = useState<string>()
  if (copiedText !== undefined && copiedText !== copied) {
    setCopied(copiedText)
  }
  const title = match.models.map((model) => model.name).join(', ')
  const names = { product: AGENT_CLI_PRODUCT_NAMES[facts.agent], version: match.requiredVersion }
  const requires =
    match.kind === 'update'
      ? t('host.updates.requiresVersion', 'Requires {{product}} {{version}}+', names)
      : match.switchCommand
        ? t('host.updates.switchTo', 'Switch to {{target}}', {
            target: modelCliSwitchTarget(match.switchCommand)
          })
        : t('host.updates.channelLag', 'Requires {{product}} {{version}}+ (channel v{{latest}})', {
            ...names,
            latest: match.channelLatestVersion ?? ''
          })
  const action = modelCliUpdateAction(match, facts)
  const accent = { valueColor: colors.accentBlue, disabled: props.online && !confirmed }
  const { manual } = facts
  const reason = match.kind === 'update' && manual && 'message' in manual ? manual.message : null
  let variant: Partial<ComponentProps<typeof ListRow>> = {
    subtitle: reason ? `${requires}\n${reason}` : requires,
    subtitleLines: 7
  }
  if (facts.phase === 'running') {
    variant = {
      accessible: true,
      accessibilityLabel: `${title}, ${t('host.updates.updating', 'Updating…')}`,
      accessory: <ActivityIndicator size="small" color={colors.textSecondary} />
    }
  } else if (action?.kind === 'copy') {
    const { command } = action
    variant = { ...accent, value: t('common.copy', 'Copy'), onPress: () => props.onCopy(command) }
    if (copied === command) {
      variant.subtitle = t('host.updates.runItOn', 'Run it on {{host}}', { host: props.hostName })
    }
    if (copiedText === command) {
      variant.value = t('common.copied', 'Copied')
      variant.valueColor = undefined
    }
  } else if (action?.kind === 'open') {
    const { url } = action
    variant = { ...accent, value: t('common.open', 'Open'), onPress: () => openExternalLink(url) }
    variant.accessibilityRole = 'link'
  } else if (action && facts.phase === 'failed') {
    variant = {
      subtitle: t('host.updates.updateFailed', 'Update failed'),
      subtitleColor: colors.statusRed,
      onPress: props.onOpenFailure,
      accessory: props.retryable ? (
        <MobileBotTextButton
          accent
          label={t('host.updates.tryAgain', 'Try again')}
          disabled={!confirmed}
          onPress={props.onStart}
        />
      ) : undefined
    }
  } else if (action) {
    variant = { ...accent, value: t('host.updates.update', 'Update'), onPress: props.onStart }
    variant.disabled = !confirmed
  }
  return (
    <ListGroup style={{ marginTop: spacing.md }}>
      <ListRow title={title} wrapTitle subtitle={requires} {...variant} />
    </ListGroup>
  )
}
