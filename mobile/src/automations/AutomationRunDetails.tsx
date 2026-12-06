import type { Translate } from '../i18n/mobile-i18n'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import {
  automationRunEventSourceKey,
  sayAutomationRunEnglish
} from '../../../src/shared/automations/automation-run-row-words'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Copy, Ellipsis, SquareTerminal } from 'lucide-react-native'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { getAutomationRunContent } from '../../../src/shared/automations/history/automation-run-content'
import { mobileSessionRouteTarget } from '../session/mobile-session-route'
import { hostStackRouteHref } from '../navigation/host-stack-navigation'
import { useRouteHandoff } from '../navigation/route-handoff'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { Button } from '../ui/components/Button'
import { IconButton } from '../ui/components/IconButton'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Menu } from '../ui/components/Menu'
import { Text } from '../ui/components/Text'
import { Toast, type ToastRequest } from '../ui/components/Toast'
import { ScrollView, Text as CssText, View } from '../ui/primitives'
import { AutomationNote, type AutomationHeaderBar } from './AutomationControls'
import { AutomationToolbar } from './AutomationDetail'
import { mobileUsageLimitClock } from '../bots/mobile-usage-limit-copy'
import { automationRunErrorText, automationRunStatusLabel } from './automation-run-presentation'
import { canOpenAutomationRunAgent } from './automation-run-agent'
import type { MobileAutomationRun } from './automation-reply-schema'
import type { AutomationRunObservation } from './use-automation-runs'
import { useFullAutomationRun } from './use-full-automation-run'
import {
  nativeChatFontScale,
  useNativeChatTextSettingsFollowingShell
} from '../session/native-chat/preferences/native-chat-text-settings'
import { scaledType } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'

export function AutomationRunDetails(props: {
  run: MobileAutomationRun
  client: RpcClient | null
  hostId: string
  executionHost?: ExecutionHostId
  connected: boolean
  history: AutomationRunObservation
  /** The page's offline and failure notes, above the run. */
  notes: ReactNode
  /** The menu's Copied toast, drawn above Open agent's bar. */
  toast: ToastRequest | null
  onDismissToast: () => void
}) {
  const insets = useSafeAreaInsets()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const outputFontScale = nativeChatFontScale(useNativeChatTextSettingsFollowingShell().size)
  // Read once, as the row that opened the page just did; a clock here would wake every minute for a label
  // that changes about once a day.
  const [openedAt] = useState(() => Date.now())
  const history = props.history
  const full = useFullAutomationRun(
    props.client,
    props.connected,
    history.selected ?? props.run,
    history.scope
  )
  const run = full.run
  const runError = automationRunErrorText(run, t)
  const [opening, setOpening] = useState(false)
  const [barHeight, setBarHeight] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const router = useRouteHandoff()
  const mounted = useRef(false)
  const epoch = useRef(0)
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  }, [props])
  useEffect(() => {
    mounted.current = true
    const changed = () => {
      epoch.current++
      setOpening(false)
    }
    changed()
    const stop = props.client?.onStateChange(changed)
    return () => {
      mounted.current = false
      epoch.current++
      stop?.()
    }
  }, [props.client, props.hostId, props.executionHost])
  async function openAgent() {
    if (!props.client || opening) {
      return
    }
    setOpening(true)
    setError(null)
    const client = props.client
    const generation = client.getGeneration?.()
    const at = epoch.current
    const current = () =>
      mounted.current &&
      at === epoch.current &&
      client === latest.current.client &&
      props.hostId === latest.current.hostId &&
      props.executionHost === latest.current.executionHost &&
      generation === client.getGeneration?.() &&
      client.getState() === 'connected'
    try {
      const found = await canOpenAutomationRunAgent(client, run)
      if (!current()) {
        return
      }
      if (found === 'unverifiable') {
        setError(
          t(
            'automations.mobile.couldNotVerifyTheOriginalAgentPaneReconnectAndTryAgain',
            'Could not verify the original agent pane. Reconnect and try again.'
          )
        )
        return
      }
      if (found !== 'available' || !run.workspaceId || !run.terminalPaneKey) {
        setError(
          t(
            'automations.mobile.theOriginalAgentPaneIsNoLongerAvailableToOpenSavedOutputRemainsHere',
            'The original agent pane is no longer available to open. Saved output remains here.'
          )
        )
        return
      }
      router.push(
        hostStackRouteHref(
          mobileSessionRouteTarget({
            hostId: props.hostId,
            worktreeId: run.workspaceId,
            paneKey: run.terminalPaneKey,
            name: run.workspaceDisplayName ?? run.title,
            executionHost: props.executionHost
          })
        )
      )
    } catch {
      if (current()) {
        setError(
          t(
            'automations.mobile.couldNotVerifyTheOriginalAgentPaneReconnectAndTryAgain',
            'Could not verify the original agent pane. Reconnect and try again.'
          )
        )
      }
    } finally {
      if (current()) {
        setOpening(false)
      }
    }
  }
  const trigger =
    run.trigger === 'manual'
      ? t('automations.mobile.runNow', 'Run now')
      : run.trigger === 'event'
        ? sayAutomationRunEnglish(automationRunEventSourceKey(run))
        : t('automations.mobile.schedule', 'Schedule')
  const workspace = run.workspaceDisplayName ?? run.runContext?.path ?? run.workspaceId
  // Only a cut output earns a line; when it was captured adds nothing the run's time doesn't say.
  const truncated = run.outputSnapshot?.truncated
    ? t('automations.mobile.outputTruncated', 'Output truncated by host')
    : null
  // A run that failed before any output says why once, under its facts.
  const output = getAutomationRunContent(
    { ...run, error: runError },
    t('automations.mobile.noOutput', 'No output content available.')
  )
  // Open agent shows only when the run's pane can open; a gone pane reads as an error on tap.
  const canOpen = props.connected && Boolean(run.terminalPaneKey) && Boolean(run.workspaceId)
  return (
    <>
      <ScrollView className="flex-1" contentContainerClassName="grow pb-6">
        {props.notes}
        {history.error ? (
          <AutomationNote error className="px-4 pt-2">
            {history.error}
          </AutomationNote>
        ) : null}
        {history.unavailable ? (
          <AutomationNote className="px-4 pt-2">
            {t(
              'automations.mobile.runNoLongerRetained',
              'This run is no longer in the host’s history.'
            )}
          </AutomationNote>
        ) : null}
        <View className="gap-0.5 px-4 pt-4 pb-2">
          <Text variant="title" accessibilityRole="header">
            {run.title}
          </Text>
          <Text variant="subhead" tone="muted">
            {automationRunStatusLabel(run.status, t)}
          </Text>
        </View>
        <ListSection variant="plain">
          <ListRow
            key="status"
            title={t('automations.mobile.status', 'Status')}
            value={automationRunStatusLabel(run.status, t)}
          />
          <ListRow
            key="started"
            title={
              run.startedAt !== null
                ? t('automations.mobile.started', 'Started')
                : t('automations.mobile.scheduledFor', 'Scheduled for')
            }
            value={mobileUsageLimitClock(run.startedAt ?? run.scheduledFor, openedAt, intlLocale)}
          />
          <ListRow
            key="trigger"
            title={t('automations.mobile.trigger', 'Trigger')}
            value={trigger}
          />
          {workspace ? (
            <ListRow
              key="workspace"
              title={t('automations.mobile.workspace', 'Workspace')}
              value={workspace}
            />
          ) : null}
        </ListSection>
        {runError ? (
          <AutomationNote error className="px-4 pt-2">
            {runError}
          </AutomationNote>
        ) : null}
        {output === runError ? null : (
          <ListSection variant="plain" header={t('automations.mobile.output', 'Output')}>
            {/* The chat text size setting scales it, so its size is set at run time. */}
            <CssText
              selectable
              className="px-4 py-3 font-mono text-foreground"
              style={scaledType(13, outputFontScale, 6)}
            >
              {output}
            </CssText>
          </ListSection>
        )}
        {full.failed ? (
          <>
            <AutomationNote error className="px-4 pt-2">
              {t('automations.mobile.fullOutputUnavailable', "Couldn't load the full output.")}
            </AutomationNote>
            <ListSection variant="plain">
              <ListRow
                title={t('automations.mobile.retryFullOutput', 'Retry')}
                tone="action"
                disabled={!props.connected}
                onPress={full.retry}
              />
            </ListSection>
          </>
        ) : truncated ? (
          <AutomationNote className="px-4 pt-2">{truncated}</AutomationNote>
        ) : null}
        {error ? (
          <AutomationNote error className="px-4 pt-2">
            {error}
          </AutomationNote>
        ) : null}
      </ScrollView>
      {canOpen ? (
        <AutomationToolbar bottomInset={insets.bottom} onHeight={setBarHeight}>
          <Button
            label={t('automations.mobile.openAgent', 'Open agent')}
            icon={SquareTerminal}
            loading={opening}
            onPress={() => void openAgent()}
          />
        </AutomationToolbar>
      ) : (
        <View style={{ height: insets.bottom }} />
      )}
      <Toast
        toast={props.toast}
        bottomInset={canOpen ? barHeight : insets.bottom}
        onDismiss={props.onDismissToast}
      />
    </>
  )
}

/** The run's bar: its title over its status, and ⋯ with Copy run ID. */
export function automationRunBar(
  run: MobileAutomationRun,
  onBack: () => void,
  showToast: (message: string) => void,
  t: Translate
): AutomationHeaderBar {
  return {
    page: {
      kind: 'run',
      title: run.title,
      subtitle: automationRunStatusLabel(run.status, t),
      onBack
    },
    trailing: <AutomationRunMenu runId={run.id} showToast={showToast} />
  }
}

function AutomationRunMenu(props: { runId: string; showToast: (message: string) => void }) {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HostInstance>(null)
  return (
    <>
      <View ref={anchor} collapsable={false}>
        <IconButton
          icon={Ellipsis}
          accessibilityLabel={t('automations.mobile.moreActions', 'More actions')}
          onPress={() => setOpen(true)}
        />
      </View>
      <Menu
        visible={open}
        anchorRef={anchor}
        onClose={() => setOpen(false)}
        groups={[
          [
            {
              label: t('automations.mobile.copyRunId', 'Copy run ID'),
              icon: Copy,
              onPress: () =>
                void clipboard.writeText(props.runId).then(
                  () => props.showToast(t('common.copied', 'Copied')),
                  () => props.showToast(t('automations.mobile.copyFailed', 'Couldn’t copy'))
                )
            }
          ]
        ]}
      />
    </>
  )
}
