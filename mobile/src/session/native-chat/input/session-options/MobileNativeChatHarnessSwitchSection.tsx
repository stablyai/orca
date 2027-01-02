import type { ReactElement } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  isReadOnlySessionOptionValue,
  sessionOptionDispatchUnconfirmed,
  type SessionOptionDescriptor,
  type SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  nativeChatModelPillLabel,
  nativeChatOptionValuesLabel,
  nativeChatSessionOptionLabel,
  type NativeChatSessionOptionSay
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sortNativeChatSessionOptions } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import { speedButtonTiers } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-speed-tiers'
import { isFastServiceTier } from '../../../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import {
  ListGroup,
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListRow
} from '../../../../components/list/ListGroup'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import { mobileNativeChatSessionOptionSay } from './native-chat-session-option-copy'
import {
  mobileModelPillName,
  mobileSessionOptionSummaryValue
} from './mobile-native-chat-session-option-labels'
import {
  descriptorRowElements,
  SessionOptionCaption,
  SessionOptionSummaryRow,
  showsSessionOptionAsSwitch
} from './MobileNativeChatSessionOptionRows'
import {
  useMobileHarnessSwitchPicker,
  type MobileHarnessSwitchAgentOption,
  type MobileHarnessSwitchPickerContext,
  type MobileHarnessSwitchPickerData
} from './use-mobile-harness-switch-picker'

export const SESSION_OPTIONS_AGENT = '\u0000agent'

export function MobileHarnessSwitchQueryBridge(props: {
  harnessSwitch: MobileStructuredHarnessSwitch
  context: MobileHarnessSwitchPickerContext
  sheetOpen: boolean
  children: (data: MobileHarnessSwitchPickerData) => React.JSX.Element | null
}): React.JSX.Element | null {
  return props.children(useMobileHarnessSwitchPicker(props))
}

export function resolvePickerLists(
  rawSnapshot: readonly SessionOptionDescriptor[],
  harnessSwitch: MobileStructuredHarnessSwitch | null,
  pickerData: MobileHarnessSwitchPickerData | null,
  page: string | null
) {
  const snapshot = rawSnapshot.filter((d) => d.id !== 'interactionMode')
  const activeAgent = harnessSwitch?.activeAgent ?? null
  const pendingSwitch = harnessSwitch?.pendingSwitch ?? null
  const selectedAgent = harnessSwitch?.selectedAgent ?? activeAgent
  const hasAgentSwitch = activeAgent !== null
  const switchingTarget = pendingSwitch !== null && pendingSwitch.agent !== activeAgent
  const hasControls = snapshot.some((d) => d.settable) || hasAgentSwitch
  const liveModel = snapshot.find((d) => d.category === 'model')
  const permission = snapshot.find((d) => d.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  const liveOptions = sortNativeChatSessionOptions(snapshot).filter(
    (d) => d !== liveModel && d !== permission
  )
  const targets = pickerData?.targetDescriptors ?? []
  const targetModel = targets.find((d) => d.category === 'model')
  const targetOptions = sortNativeChatSessionOptions(targets).filter((d) => d !== targetModel)
  const model = switchingTarget ? targetModel : liveModel
  const options = switchingTarget ? targetOptions : liveOptions
  const homeRows = [...(model ? [model] : []), ...options]
  const agentView = hasAgentSwitch && page === SESSION_OPTIONS_AGENT
  const selectable = [...homeRows, ...(permission ? [permission] : [])]
  const activeDescriptor =
    hasControls && !agentView ? selectable.find((d) => d.id === page) : undefined
  const agentList =
    pickerData?.agents && pickerData.agents.length > 0
      ? pickerData.agents
      : activeAgent
        ? [{ agent: activeAgent, label: mobileTuiAgentLabel(activeAgent) }]
        : []
  const agentOption = (agent: string): MobileHarnessSwitchAgentOption =>
    agentList.find((option) => option.agent === agent) ?? {
      agent,
      label: mobileTuiAgentLabel(agent)
    }
  return {
    activeAgent,
    pendingSwitch,
    selectedAgent,
    hasAgentSwitch,
    switchingTarget,
    hasControls,
    liveModel,
    permission,
    liveOptions,
    targetModel,
    model,
    options,
    homeRows,
    agentView,
    activeDescriptor,
    agentList,
    agentOption
  }
}

function codexSpeed(options: readonly SessionOptionDescriptor[]): 'fast' | 'ultrafast' | undefined {
  const speed =
    options.find((d) => d.id === 'serviceTier') ?? options.find((d) => d.id === 'fastMode')
  if (!speed || speed.valueSource === 'unknown' || speed.action) {
    return undefined
  }
  const { kind } = speed
  if (kind.type === 'boolean') {
    return speed.id === 'fastMode' && kind.currentValue ? 'fast' : undefined
  }
  const tier = speedButtonTiers(speed)?.tiers.find((choice) => choice.value === kind.currentValue)
  if (!tier) {
    return undefined
  }
  if (isFastServiceTier(tier)) {
    return 'fast'
  }
  return tier.value.toLowerCase() === 'ultrafast' || tier.label.toLowerCase() === 'ultrafast'
    ? 'ultrafast'
    : undefined
}

export function resolvePickerPillCopy(
  v: ReturnType<typeof resolvePickerLists>,
  targetModelLabel: string | undefined,
  permissionColor: string | undefined,
  permissionDeferred: string | null | undefined,
  permissionReported: string | undefined,
  say: NativeChatSessionOptionSay,
  t: Translate
) {
  const speed = v.model && v.selectedAgent === 'codex' ? codexSpeed(v.options) : undefined
  const {
    switchingTarget,
    pendingSwitch,
    activeAgent,
    targetModel,
    liveModel,
    permission,
    liveOptions
  } = v
  if (switchingTarget && pendingSwitch) {
    const agent = v.agentOption(pendingSwitch.agent).label
    const primary =
      targetModel?.kind.type === 'select' && targetModel.kind.currentValue
        ? nativeChatModelPillLabel(targetModel, say)
        : (targetModelLabel ?? pendingSwitch.modelLabel ?? agent)
    const hasModel =
      (targetModel?.kind.type === 'select' && Boolean(targetModel.kind.currentValue)) ||
      Boolean(targetModelLabel ?? pendingSwitch.modelLabel)
    const baseLabel =
      hasModel && primary !== agent
        ? t(
            'chat.harnessSwitch.pillLabelWithModel',
            'Switches to {{agent}} for your next message, {{model}}',
            { agent, model: primary }
          )
        : t('chat.harnessSwitch.pendingNextTurn', 'Switches to {{agent}} for your next message', {
            agent
          })
    const label = speed ? `${baseLabel}, ${nativeChatOptionValuesLabel(v.options, say)}` : baseLabel
    return {
      speed,
      primary: mobileModelPillName(targetModel, primary),
      accessibleName: permissionColor
        ? `${label}, ${permissionDeferred ?? permissionReported ?? t('components.native-chat.composer.permissionFullAccess', 'Full access')}`
        : label
    }
  }
  const primary = liveModel
    ? nativeChatModelPillLabel(liveModel, say)
    : permission || liveOptions.length > 0
      ? mobileSessionOptionSummaryValue((permission ?? liveOptions[0])!, t)
      : v.agentOption(activeAgent!).label
  const modelPermission = permissionDeferred ?? (permissionColor ? permissionReported : undefined)
  const modelValue = [
    primary,
    (liveModel && nativeChatOptionValuesLabel(liveOptions, say)) || null,
    liveModel && modelPermission
  ]
    .filter(Boolean)
    .join(' ')
  return {
    speed,
    primary: mobileModelPillName(liveModel, primary),
    accessibleName: liveModel
      ? permissionColor && !modelPermission
        ? t('chat.sessionOptionPickers.modelFullAccessLabel', 'Model, {{value}}, full access', {
            value: modelValue
          })
        : t('chat.sessionOptionPickers.modelLabel', 'Model, {{value}}', { value: modelValue })
      : permission || liveOptions.length > 0
        ? t('chat.sessionOptionPickers.permissionsLabel', 'Permissions, {{value}}', {
            value: permissionDeferred ?? permissionReported ?? primary
          })
        : t('chat.sessionOptionPickers.agentLabel', 'Agent, {{value}}', { value: primary })
  }
}

export function sessionOptionHomeRow(
  descriptor: SessionOptionDescriptor,
  locked: (d: SessionOptionDescriptor) => boolean,
  onSetOption: (d: SessionOptionDescriptor, v: SessionOptionValue) => void,
  onNavigate: (page: string) => void,
  t: Translate
): ReactElement[] {
  const say = mobileNativeChatSessionOptionSay(t)
  const disabled = locked(descriptor) || !descriptor.settable
  if (showsSessionOptionAsSwitch(descriptor)) {
    return descriptorRowElements(
      {
        descriptor,
        disabled,
        onSetOption: (v) => onSetOption(descriptor, v),
        onInvokeAction: () => onNavigate(descriptor.id)
      },
      t
    )
  }
  return [
    <SessionOptionSummaryRow
      key={descriptor.id}
      label={nativeChatSessionOptionLabel(descriptor, say)}
      value={
        descriptor.category === 'model'
          ? nativeChatModelPillLabel(descriptor, say)
          : mobileSessionOptionSummaryValue(descriptor, t)
      }
      valueLines={descriptor.category === 'model' || descriptor.id === 'model' ? 3 : undefined}
      subtitle={
        sessionOptionDispatchUnconfirmed(descriptor)
          ? t('chat.sessionOptionPickers.dispatchUnconfirmed', 'Sent to the agent — not confirmed')
          : undefined
      }
      disabled={disabled}
      onPress={
        isReadOnlySessionOptionValue(descriptor) ? undefined : () => onNavigate(descriptor.id)
      }
    />
  ]
}

function FooterAction(props: {
  message: string
  actionLabel: string
  disabled?: boolean
  onAction: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.footerRow}>
      <Text style={styles.footerText}>{props.message}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.actionLabel}
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        hitSlop={8}
        onPress={props.onAction}
        style={({ pressed }) => [pressed && !props.disabled && styles.pressed]}
      >
        <Text style={[styles.footerBtn, props.disabled && styles.disabled]}>
          {props.actionLabel}
        </Text>
      </Pressable>
    </View>
  )
}

export function AgentOptionIcon(props: {
  option: MobileHarnessSwitchAgentOption
  size: number
}): React.JSX.Element {
  const { agent, ...icon } = props.option
  return <MobileAgentIcon agentId={agent} size={props.size} {...icon} />
}

export function MobileNativeChatAgentSummaryRow(props: {
  option: MobileHarnessSwitchAgentOption
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <SessionOptionSummaryRow
      key={SESSION_OPTIONS_AGENT}
      label={t('chat.sessionOptionPickers.agent', 'Agent')}
      value={props.option.label}
      valueIcon={<AgentOptionIcon option={props.option} size={16} />}
      disabled={props.disabled}
      onPress={props.onPress}
    />
  )
}

export function MobileNativeChatHarnessSwitchFooter({
  harnessSwitch,
  agentOption
}: {
  harnessSwitch: MobileStructuredHarnessSwitch | null
  agentOption: (agent: string) => MobileHarnessSwitchAgentOption
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const pending = harnessSwitch?.pendingSwitch
  if (harnessSwitch && pending) {
    const words = t(
      'chat.harnessSwitch.pendingNextTurn',
      'Switches to {{agent}} for your next message',
      { agent: harnessSwitch.targetModelLabel ?? agentOption(pending.agent).label }
    )
    return (
      <FooterAction
        message={
          pending.changedVia === 'cli'
            ? `${words} · ${t('chat.harnessSwitch.viaCli', 'via CLI')}`
            : words
        }
        actionLabel={t('common.cancel', 'Cancel')}
        disabled={harnessSwitch.switching || harnessSwitch.unavailableReason === 'host-unreachable'}
        onAction={() => void harnessSwitch.cancelSwitch()}
      />
    )
  }
  if (harnessSwitch?.queuedSwitchAgent) {
    return (
      <SessionOptionCaption>
        {t('chat.harnessSwitch.queuedMessageSwitchesTo', 'Queued message switches to {{agent}}', {
          agent: agentOption(harnessSwitch.queuedSwitchAgent).label
        })}
      </SessionOptionCaption>
    )
  }
  return null
}

export function MobileNativeChatAgentSubPage(props: {
  agents: readonly MobileHarnessSwitchAgentOption[]
  harnessSwitch: MobileStructuredHarnessSwitch
  busy: boolean
  hostName: string | null | undefined
  inventoryFailed: boolean
  onRetryInventory?: () => void
  onPicked: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { activeAgent, selectedAgent, pendingSwitch, switching, unavailableReason } =
    props.harnessSwitch
  const switchingTarget = pendingSwitch !== null && pendingSwitch.agent !== activeAgent
  const host = props.hostName || t('chat.pairedServerAsk.thisServer', 'this server')
  const lockText =
    unavailableReason === 'host-outdated'
      ? t('chat.harnessSwitch.hostOutdated', 'Switching needs a newer version on {{host}}', {
          host
        })
      : unavailableReason === 'host-unsupported'
        ? props.hostName
          ? t('chat.harnessSwitch.hostUnsupported', "{{host}} can't switch agents yet", {
              host: props.hostName
            })
          : t('chat.harnessSwitch.serverUnsupported', "This server can't switch agents yet")
        : unavailableReason === 'host-unreachable'
          ? t('chat.harnessSwitch.hostUnreachable', "Can't reach {{host}}", { host })
          : null
  return (
    <>
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {props.agents.map((entry) => {
          const isCurrent = entry.agent === activeAgent
          return (
            <ListRow
              key={entry.agent}
              title={entry.label}
              leading={<AgentOptionIcon option={entry} size={18} />}
              value={
                isCurrent && switchingTarget
                  ? t('chat.harnessSwitch.currentAgent', 'Current')
                  : undefined
              }
              selected={entry.agent === selectedAgent}
              disabled={
                props.busy ||
                switching ||
                unavailableReason === 'host-unreachable' ||
                (unavailableReason != null && !isCurrent)
              }
              onPress={() => {
                if (entry.agent !== selectedAgent) {
                  void (isCurrent
                    ? props.harnessSwitch.cancelSwitch()
                    : props.harnessSwitch.switchTo(entry.agent))
                }
                props.onPicked()
              }}
            />
          )
        })}
      </ListGroup>
      {lockText ? (
        <SessionOptionCaption>{lockText}</SessionOptionCaption>
      ) : props.inventoryFailed && props.onRetryInventory ? (
        <FooterAction
          message={t('chat.harnessSwitch.loadFailed', "Couldn't load agents")}
          actionLabel={t('common.retry', 'Retry')}
          onAction={props.onRetryInventory}
        />
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  pressed: pressedStyle,
  disabled: { color: colors.textMuted },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.sm
  },
  footerText: { flex: 1, color: colors.textMuted, fontSize: typography.metaSize },
  footerBtn: { color: colors.textSecondary, fontSize: typography.metaSize, fontWeight: '500' }
}))
