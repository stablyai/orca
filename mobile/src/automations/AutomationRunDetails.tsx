import type { Translate } from '../i18n/mobile-i18n'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import {
  automationRunEventSourceKey,
  sayAutomationRunEnglish
} from '#shared/automations/automation-run-row-words'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ScrollView, Text, View, type HostInstance } from 'react-native'
import { Copy, Ellipsis, SquareTerminal } from 'lucide-react-native'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getAutomationRunOccurrenceAt } from '#shared/automations/history/automation-run'
import { getAutomationRunContent } from '#shared/automations/history/automation-run-content'
import { mobileSessionRouteTarget } from '../session/mobile-session-route'
import { hostStackRouteHref } from '../navigation/host-stack-navigation'
import { useRouteHandoff } from '../navigation/route-handoff'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { asNavBarButton, NavBarButton } from '../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import { RailMainAction } from '../components/nav-bar/RailMainAction'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { MobileMarkdown } from '../components/markdown/MobileMarkdown'
import { TransientToast } from '../components/feedback/TransientToast'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import type { AutomationHeaderBar } from './AutomationControls'
import { mobileUsageLimitClock } from '../bots/core/mobile-usage-limit-copy'
import {
  automationRunErrorText,
  automationRunStartedAt,
  automationRunStatusLabel,
  runMatchesOutcome
} from './automation-run-presentation'
import { canOpenAutomationRunAgent } from './automation-run-agent'
import type { MobileAutomationRun } from './automation-reply-schema'
import type { AutomationRunObservation } from './use-automation-runs'
import { useFullAutomationRun } from './use-full-automation-run'
import { mobileRunSessionText } from './run-session-copy'
import { useNow } from '../hooks/use-now'
import { automationStylesSheet as stylesSheet } from './automation-styles'
import { useNavRail } from '../layout/nav-rail'
import { useThemedStyles } from '../theme/themed-styles'
import {
  nativeChatFontScale,
  useNativeChatTextSettingsFollowingShell
} from '../session/native-chat/preferences/native-chat-text-settings'
import { scaledType } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { failToast } from '../components/feedback/fail-toast'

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
  toast: string | null
}) {
  const styles = useThemedStyles(stylesSheet)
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
  const startedAt = automationRunStartedAt(run)
  const runError = automationRunErrorText(run, t)
  const now = useNow(60_000)
  // The history row carries session updates; the fetched full run is cached.
  const sessionText = mobileRunSessionText(
    (history.selected ?? props.run).session,
    now,
    t,
    intlLocale
  )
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
  // What the agent answered; a check command's output and Orca's own lines are not Markdown.
  const reply = Boolean(run.outputSnapshot?.content.trim())
  // Open agent shows only when the run's pane can open; a gone pane reads as an error on tap.
  const canOpen = props.connected && Boolean(run.terminalPaneKey) && Boolean(run.workspaceId)
  const inRail = useNavRail()
  const open = {
    label: t('automations.mobile.openAgent', 'Open agent'),
    icon: SquareTerminal,
    busy: opening,
    onPress: () => void openAgent()
  }
  return (
    <>
      <ScrollView style={styles.screen} contentContainerStyle={styles.grouped}>
        {props.notes}
        {history.error ? <SettingsNote error>{history.error}</SettingsNote> : null}
        {history.unavailable ? (
          <SettingsNote>
            {t(
              'automations.mobile.runNoLongerRetained',
              'This run is no longer in the host’s history.'
            )}
          </SettingsNote>
        ) : null}
        <SettingsSection
          first
          footer={runError ? <SettingsNote error>{runError}</SettingsNote> : undefined}
        >
          <ListRow
            title={t('automations.mobile.status', 'Status')}
            value={automationRunStatusLabel(run.status, t)}
          />
          <ListRow
            title={
              startedAt !== null
                ? t('automations.mobile.started', 'Started')
                : t('automations.mobile.scheduledFor', 'Scheduled for')
            }
            value={mobileUsageLimitClock(
              startedAt ??
                (runMatchesOutcome(run, 'skipped')
                  ? getAutomationRunOccurrenceAt(run)
                  : run.scheduledFor),
              openedAt,
              intlLocale
            )}
          />
          <ListRow title={t('automations.mobile.trigger', 'Trigger')} value={trigger} />
          {sessionText ? (
            <ListRow
              title={t('automations.mobile.runSession.row', 'Session')}
              // A closure reason is a sentence: it wraps under the title instead of cutting.
              subtitle={sessionText}
              subtitleLines={4}
            />
          ) : null}
          {workspace ? (
            <ListRow title={t('automations.mobile.workspace', 'Workspace')} value={workspace} />
          ) : null}
        </SettingsSection>
        {output === runError ? null : (
          <>
            <SectionHeader title={t('automations.mobile.output', 'Output')} />
            <ListGroup>
              {reply ? (
                <View style={styles.reply}>
                  <MobileMarkdown content={output} textScale={outputFontScale} rangeSelectable />
                </View>
              ) : (
                <Text selectable style={[styles.output, scaledType(13, outputFontScale, 6)]}>
                  {output}
                </Text>
              )}
            </ListGroup>
          </>
        )}
        {full.failed ? (
          <>
            <SettingsNote error>
              {t('automations.mobile.fullOutputUnavailable', "Couldn't load the full output.")}
            </SettingsNote>
            <SettingsSection>
              <ListRow
                title={t('automations.mobile.retryFullOutput', 'Retry')}
                accent
                disabled={!props.connected}
                onPress={full.retry}
              />
            </SettingsSection>
          </>
        ) : truncated ? (
          <SettingsNote>{truncated}</SettingsNote>
        ) : null}
        {error ? <SettingsNote error>{error}</SettingsNote> : null}
      </ScrollView>
      {!canOpen ? null : inRail ? (
        <RailMainAction {...open} />
      ) : (
        <View
          style={styles.bottomBar}
          onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}
        >
          <SheetPrimaryButton {...open} />
        </View>
      )}
      <TransientToast message={props.toast} bottomInset={canOpen && !inRail ? barHeight : 0} />
    </>
  )
}

/** The run's bar: its title over its status, and ⋯ with Copy run ID. */
export function automationRunBar(
  run: MobileAutomationRun,
  onBack: (() => void) | null,
  showToast: (message: string) => void,
  t: Translate
): AutomationHeaderBar {
  return {
    page: { title: run.title, subtitle: automationRunStatusLabel(run.status, t), onBack },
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
      <NavBarButton
        ref={anchor}
        icon={Ellipsis}
        accessibilityLabel={t('automations.mobile.moreActions', 'More actions')}
        onPress={() => setOpen(true)}
      />
      <PullDownMenu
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
                  () =>
                    failToast(props.showToast, t('automations.mobile.copyFailed', 'Couldn’t copy'))
                )
            }
          ]
        ]}
      />
    </>
  )
}
asNavBarButton(AutomationRunMenu)
