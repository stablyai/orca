import { useContext, useState } from 'react'
import { ActivityIndicator } from 'react-native'
import { AGENT_CLI_PRODUCT_NAMES } from '../../../../../../src/shared/agent-launch/installation/agent-cli-product-names'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  modelCliSwitchTarget,
  modelCliUpdateAction,
  resolveModelCliUpdatePrompt,
  type ResolvedModelCliUpdatePrompt
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-model-cli-update'
import { MobileBotTextButton } from '../../../../bots/core/MobileBotTextButton'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileCopyFeedback } from '../../../../platform/clipboard/use-mobile-copy-feedback'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatNoticeContext } from '../../transcript/notices/mobile-native-chat-notice-context'
import type { MobileModelCliUpdate } from './use-mobile-model-cli-update'

/** The models `model`'s list lacks for want of a newer CLI, or null when none match `query`. */
export function modelCliUpdateMatch(
  cliUpdate: MobileModelCliUpdate | null,
  model: SessionOptionDescriptor,
  query: string
): ResolvedModelCliUpdatePrompt | null {
  if (!cliUpdate || model.kind.type !== 'select') {
    return null
  }
  const listed = new Set(model.kind.choices.map((choice) => choice.value))
  return resolveModelCliUpdatePrompt(cliUpdate, listed, query)
}

/** The row under a list without a search, or nothing while it needs no newer CLI. */
export function MobileNativeChatModelCliUpdateSection(props: {
  model: SessionOptionDescriptor
  cliUpdate: MobileModelCliUpdate | null
  onOpenFailure: () => void
}): React.JSX.Element | null {
  const { cliUpdate, onOpenFailure } = props
  const match = modelCliUpdateMatch(cliUpdate, props.model, '')
  return cliUpdate && match ? (
    <MobileNativeChatModelCliUpdateRow
      match={match}
      cliUpdate={cliUpdate}
      onOpenFailure={onOpenFailure}
    />
  ) : null
}

/** Under a model list: the models a newer CLI would bring, and what the person can do about it. */
export function MobileNativeChatModelCliUpdateRow({
  match,
  cliUpdate,
  onOpenFailure
}: {
  match: ResolvedModelCliUpdatePrompt
  cliUpdate: MobileModelCliUpdate
  onOpenFailure: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { toast } = useContext(MobileNativeChatNoticeContext)
  const { copyText, copiedText, copyAnnouncement } = useMobileCopyFeedback()
  // Where to run it stays readable after the copy's short feedback ends.
  const [copied, setCopied] = useState<string>()
  if (copiedText !== undefined && copiedText !== copied) {
    setCopied(copiedText)
  }
  const title = match.models.map((model) => model.name).join(', ')
  const product = AGENT_CLI_PRODUCT_NAMES[cliUpdate.agent]
  const version = match.requiredVersion
  const requires =
    match.kind === 'update'
      ? t('chat.modelUpdate.requires', 'Requires {{product}} {{version}}+', { product, version })
      : match.switchCommand
        ? t('chat.modelUpdate.switchTo', 'Switch to {{target}}', {
            target: modelCliSwitchTarget(match.switchCommand)
          })
        : t(
            'chat.modelUpdate.channelLag',
            'Requires {{product}} {{version}}+ (channel v{{latest}})',
            { product, version, latest: match.channelLatestVersion ?? '' }
          )
  const action = modelCliUpdateAction(match, cliUpdate)
  const { manual } = cliUpdate
  const reason = match.kind === 'update' && manual && 'message' in manual ? manual.message : null
  let row = (
    <ListRow
      title={title}
      wrapTitle
      subtitle={reason ? `${requires}\n${reason}` : requires}
      subtitleLines={7}
    />
  )
  if (action?.kind === 'copy') {
    const { command } = action
    const done = copied === command
    row = (
      <ListRow
        title={title}
        wrapTitle
        subtitle={
          done
            ? t('chat.modelUpdate.runItOn', 'Run it on {{host}}', { host: cliUpdate.hostName })
            : requires
        }
        value={done ? t('common.copied', 'Copied') : t('common.copy', 'Copy')}
        valueColor={done ? undefined : colors.accentBlue}
        onPress={() =>
          void copyText(command, () =>
            toast?.(t('host.updates.commandNotCopied', 'Couldn’t copy the command'))
          )
        }
      />
    )
  } else if (action?.kind === 'open') {
    row = (
      <ListRow
        title={title}
        wrapTitle
        subtitle={requires}
        value={t('common.open', 'Open')}
        valueColor={colors.accentBlue}
        accessibilityRole="link"
        onPress={() => void openExternalLink(action.url)}
      />
    )
  } else if (action && cliUpdate.phase === 'running') {
    row = (
      <ListRow
        title={title}
        wrapTitle
        subtitle={requires}
        accessible
        accessibilityLabel={`${title}, ${t('host.updates.updating', 'Updating…')}`}
        accessory={<ActivityIndicator size="small" color={colors.textSecondary} />}
      />
    )
  } else if (action && cliUpdate.phase === 'failed') {
    row = (
      <ListRow
        title={title}
        wrapTitle
        subtitle={t('host.updates.updateFailed', 'Update failed')}
        subtitleColor={colors.statusRed}
        onPress={onOpenFailure}
        accessory={
          <MobileBotTextButton
            accent
            label={t('host.updates.tryAgain', 'Try again')}
            disabled={!cliUpdate.online}
            onPress={cliUpdate.start}
          />
        }
      />
    )
  } else if (action) {
    row = (
      <ListRow
        title={title}
        wrapTitle
        subtitle={requires}
        value={t('host.updates.update', 'Update')}
        valueColor={colors.accentBlue}
        disabled={!cliUpdate.online}
        onPress={cliUpdate.start}
      />
    )
  }
  return (
    <>
      <ListGroup style={{ marginTop: spacing.md }}>{row}</ListGroup>
      {copyAnnouncement}
    </>
  )
}
