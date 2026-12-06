import { useId, useState } from 'react'
import { AlertTriangle, CircleCheck } from 'lucide-react-native'
import type { AgentSessionHostStatusPresentation } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
import { useHostAgentCliUpdates } from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { zoomedText } from '../messages/mobile-native-chat-message-styles'
import {
  TOOL_CODE_BOX_CLASS,
  TOOL_CODE_BOX_EDGE,
  TOOL_CODE_SCROLL,
  TOOL_CODE_SCROLL_CONTENT
} from '../tool-results/mobile-native-chat-tool-styles'
import { HAIRLINE_BORDER, NOTICE_TONE_ICON } from './mobile-native-chat-notice-styles'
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
      variant="body"
      tone="muted"
      style={zoomedText('body', fontScale)}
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
              <View className={TOOL_CODE_BOX_CLASS} style={TOOL_CODE_BOX_EDGE}>
                <MobileNativeChatOwnedScrollView
                  positionKey={detailId}
                  style={TOOL_CODE_SCROLL}
                  contentContainerStyle={TOOL_CODE_SCROLL_CONTENT}
                  nestedScrollEnabled
                  keyboardShouldPersistTaps="handled"
                >
                  <Text
                    selectable={INLINE_TEXT_SELECTION}
                    variant="mono"
                    style={zoomedText('mono', fontScale)}
                  >
                    {failureOutput}
                  </Text>
                </MobileNativeChatOwnedScrollView>
              </View>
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
  const colors = useUiColors()
  const Icon = muted ? CircleCheck : AlertTriangle
  return (
    <View
      className={
        muted
          ? 'flex-row items-start gap-2'
          : 'flex-row items-start gap-2 rounded-lg border-separator bg-card p-3'
      }
      style={muted ? undefined : HAIRLINE_BORDER}
    >
      <Icon
        size={16 * fontScale}
        color={muted ? colors.successText : colors.warningText}
        strokeWidth={ICON_STROKE}
        style={NOTICE_TONE_ICON}
      />
      <View className="flex-1">
        <Text
          selectable={INLINE_TEXT_SELECTION}
          variant="body"
          tone={muted ? 'muted' : 'warning'}
          style={zoomedText('body', fontScale)}
        >
          {text}
        </Text>
        {statusLine ? (
          <Text
            selectable={INLINE_TEXT_SELECTION}
            variant="body"
            tone="danger"
            className="mt-1"
            style={zoomedText('body', fontScale)}
          >
            {statusLine}
          </Text>
        ) : null}
        {action ? (
          <Button
            size="sm"
            label={action.label}
            loading={action.busy}
            disabled={action.disabled}
            onPress={action.onPress}
            className="mt-2 self-start"
          />
        ) : null}
        {details}
      </View>
    </View>
  )
}
