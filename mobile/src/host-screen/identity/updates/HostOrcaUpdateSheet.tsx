import { useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { Check, CircleAlert, CircleCheck, Info, SquareTerminal, WifiOff } from 'lucide-react-native'
import type { RemoteServerUpdateRestartImpact } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import { isRemoteServerCurrentButOlderThanClient } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-version-skew'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { MobileStateView } from '../../../components/feedback/MobileStateView'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../../components/list/ListGroup'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../../components/sheets/SheetSecondaryButton'
import {
  MobileAgentHostContext,
  mobileAgentHostKey,
  useMobileAgentHostScope
} from '../../../agents/mobile-agent-host-context'
import { useMobileTuiAgentLabels } from '../../../agents/use-mobile-tui-agent-label'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { DownloadProgressBar } from '../../../mobile-web-shell/presentation/DownloadProgressBar'
import {
  createDownloadProgressFeed,
  type DownloadProgressFeed
} from '../../../mobile-web-shell/presentation/download-progress-feed'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { HostOrcaRestartImpact, HostOrcaUpdate } from './host-orca-update'
import { offeredOrcaVersion } from './host-orca-update-snapshot'
import { WaitSpinner } from '../../../components/feedback/WaitSpinner'

// Many running agents would push Restart off the screen; the rest fold into one "N more" row.
const RESTART_ROWS_SHOWN = 4
// Long enough to read "Updated to"; the toast where the user is says it again.
const UPDATED_CLOSE_MS = 1500

/** One sheet for the whole Orca update on a computer: download, who restarts, restart, back online. */
export function HostOrcaUpdateSheet(props: {
  visible: boolean
  hostId?: string | null
  hostName: string
  update: HostOrcaUpdate
  online: boolean
  clientVersion?: string | null
  clientName?: string
  /** Its restart waits until nothing it would stop is running. */
  waiting: boolean
  onClose: () => void
  /** Runs the update from here to the end. */
  onUpdate: () => void
  onRecheck: () => void
  onRestartNow: () => void
  onRestartWhenQuiet: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const contextHost = useMobileAgentHostScope()
  const agentHost = mobileAgentHostKey(props.hostId ?? contextHost)
  const { entry, snapshot, impact } = props.update
  const phase = entry?.phase ?? 'available'
  const currentVersion = entry?.currentVersion?.trim() || snapshot?.appVersion?.trim() || null
  const olderThanClient =
    entry !== null &&
    isRemoteServerCurrentButOlderThanClient({
      phase: entry.phase,
      currentVersion,
      clientVersion: entry.clientVersion ?? props.clientVersion
    })
  const clientName = props.clientName?.trim() || null
  const target = entry?.targetVersion ?? offeredOrcaVersion(snapshot)
  const [feed] = useState(createDownloadProgressFeed)
  const percent = phase === 'downloading' ? Math.round(entry?.progress ?? 0) : 0
  useEffect(() => feed.publish(percent / 100), [feed, percent])
  const { onClose } = props
  useEffect(() => {
    if (!props.visible || phase !== 'updated') {
      return
    }
    const timer = setTimeout(onClose, UPDATED_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [props.visible, phase, onClose])

  const restarting = phase === 'restarting'
  const ended = phase === 'failed' || phase === 'updated' || phase === 'current'
  // Closing the sheet never stops these; the row carries on where it left off.
  const underway =
    props.update.busy ||
    restarting ||
    props.waiting ||
    (phase === 'downloaded' && !restartAsks(impact))
  const leading = underway
    ? t('host.updates.hide', 'Hide')
    : ended
      ? t('common.close', 'Close')
      : t('host.updates.notNow', 'Not now')
  const failureLine = orcaUpdateFailureLine(entry?.error ?? null, t)
  const timedOut = phase === 'failed' && entry?.error === 'remote_update_reconnect_timeout'
  const asks = phase === 'downloaded' && !props.waiting && !props.update.busy && restartAsks(impact)
  const steps = (
    <UpdateSteps
      phase={phase}
      percent={percent}
      feed={feed}
      target={target}
      waiting={props.waiting}
      note={
        props.waiting
          ? t(
              'host.updates.waitingNote',
              'Orca restarts as soon as nothing is running there. Keep the app open.'
            )
          : restarting
            ? t('host.updates.restartingNote', '{{host}} is away for a moment.', {
                host: props.hostName
              })
            : t(
                'host.updates.hideNote',
                'You can hide this and keep working. Open terminals keep running.'
              )
      }
    />
  )

  return (
    <BottomDrawer visible={props.visible} onClose={props.onClose}>
      <MobileAgentHostContext.Provider value={agentHost}>
        <View>
          <SheetHeader
            title={t('host.updates.updateOrca', 'Update Orca')}
            subtitle={props.hostName}
            leading={{ label: leading, symbol: 'close', onPress: props.onClose }}
          />
          {phase === 'updated' ? (
            <MobileStateView
              icon={CircleCheck}
              title={t('host.updates.updatedTo', 'Updated to {{version}}', {
                version: entry?.currentVersion ?? target ?? ''
              })}
            />
          ) : phase === 'current' ? (
            // Another client (or the computer itself) installed it first; never call an older host "up to date".
            <MobileStateView
              icon={olderThanClient ? Info : CircleCheck}
              title={
                olderThanClient
                  ? clientName
                    ? t('host.updates.olderThanHost', 'Older than {{host}}', { host: clientName })
                    : t('host.updates.olderThanClient', 'Older than this app')
                  : t('host.updates.alreadyCurrent', 'Orca is up to date')
              }
              message={currentVersion}
            />
          ) : timedOut ? (
            <MobileStateView
              icon={WifiOff}
              title={t('host.updates.notBack', '{{host}} hasn’t come back', {
                host: props.hostName
              })}
              message={t('host.updates.mayStillInstall', 'It may still be installing.')}
              action={{
                label: t('host.updates.checkAgain', 'Check again'),
                onPress: props.onRestartNow
              }}
              // Back on its old version (an install that didn't take), only a fresh try moves it on.
              secondaryAction={
                props.online
                  ? { label: t('host.updates.tryAgain', 'Try again'), onPress: props.onUpdate }
                  : null
              }
            />
          ) : phase === 'failed' ? (
            <MobileStateView
              icon={CircleAlert}
              title={t('host.updates.couldntUpdate', 'Couldn’t update')}
              message={failureLine}
              details={failureLine === entry?.error ? null : (entry?.error ?? null)}
              action={
                props.online
                  ? entry?.error === 'remote_update_runtime_changed' || entry?.needsRecheck
                    ? {
                        label: t('host.updates.checkAgain', 'Check again'),
                        onPress: props.onRecheck
                      }
                    : { label: t('host.updates.tryAgain', 'Try again'), onPress: props.onUpdate }
                  : null
              }
            />
          ) : asks ? (
            <>
              <RestartImpactList impact={impact} />
              <View style={styles.footer}>
                <SheetPrimaryButton
                  label={t('host.updates.restartWhenQuiet', 'Restart when nothing is running')}
                  disabled={!props.online}
                  onPress={props.onRestartWhenQuiet}
                />
                <SheetSecondaryButton
                  label={t('host.updates.restartNow', 'Restart now')}
                  disabled={!props.online}
                  onPress={props.onRestartNow}
                />
              </View>
            </>
          ) : phase === 'available' && !props.update.busy ? (
            <View style={styles.footer}>
              <SheetPrimaryButton
                label={t('host.updates.update', 'Update')}
                disabled={!props.online}
                onPress={props.onUpdate}
              />
            </View>
          ) : (
            <>
              {steps}
              {props.waiting ? (
                <View style={styles.waitingFooter}>
                  <SheetSecondaryButton
                    label={t('host.updates.restartNow', 'Restart now')}
                    disabled={!props.online}
                    onPress={props.onRestartNow}
                  />
                </View>
              ) : null}
            </>
          )}
        </View>
      </MobileAgentHostContext.Provider>
    </BottomDrawer>
  )
}

/** The host's failure in one line; Orca's own codes get words, anything else is the host's text. */
function orcaUpdateFailureLine(error: string | null, t: Translate): string {
  switch (error) {
    case null:
    case '':
      return t('host.updates.failedGeneric', 'The update stopped before it finished.')
    case 'remote_update_manual_required':
      return t('host.updates.failedManual', 'This computer has to be updated by hand.')
    case 'remote_update_policy_blocked':
      return t('host.updates.failedPolicy', 'This update is not allowed by your update policy.')
    case 'remote_update_server_policy_blocked':
      return t(
        'host.updates.failedServerPolicy',
        'This server’s administrator policy does not allow this update.'
      )
    case 'remote_update_version_mismatch':
      return t(
        'host.updates.failedVersionMismatch',
        'The downloaded update changed before installation. Check again before retrying.'
      )
    case 'remote_update_runtime_changed':
      return t(
        'host.updates.failedRuntimeChanged',
        'Orca restarted since it was checked. Check again before retrying.'
      )
    case 'remote_update_not_available':
    case 'remote_update_status_unavailable':
    case 'remote_update_requested_version_unavailable':
      return t('host.updates.failedGone', 'The computer no longer offers this update.')
    case 'remote_update_download_incomplete':
    case 'remote_update_not_downloaded':
      return t('host.updates.failedDownload', 'The download was interrupted.')
    case 'remote_update_updater_timeout':
      return t('host.updates.failedTimeout', 'The computer stopped answering about the update.')
    case 'host_not_connected':
      return t('host.updates.failedOffline', 'Lost the connection to the computer.')
    default:
      return error
  }
}

/** A restart asks first when it would stop something, or when the computer couldn't say. */
function restartAsks(impact: HostOrcaRestartImpact | null): boolean {
  return (
    impact?.state === 'unknown' ||
    (impact?.state === 'ready' &&
      impact.impact.chats.length +
        impact.impact.terminalPtyIds.length +
        (impact.impact.plainSshTerminals ?? []).length >
        0)
  )
}

function UpdateSteps(props: {
  phase: string
  percent: number
  feed: DownloadProgressFeed
  target: string | null
  waiting: boolean
  note: string
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const downloaded = props.phase === 'downloaded' || props.phase === 'restarting'
  const downloading = props.phase === 'downloading'
  const running = <ActivityIndicator size="small" color={colors.textSecondary} />
  const done = <Check size={18} color={colors.textPrimary} strokeWidth={2.2} />
  return (
    <>
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        <ListRow
          key="download"
          title={
            downloaded
              ? t('host.updates.downloaded', 'Downloaded')
              : t('host.updates.downloadingVersion', 'Downloading {{version}}', {
                  version: props.target ?? ''
                }).trim()
          }
          leading={downloaded ? done : running}
          value={
            downloading
              ? t('host.updates.percent', '{{percent}}%', { percent: props.percent })
              : undefined
          }
          detail={
            downloading ? (
              <View style={styles.bar}>
                <DownloadProgressBar
                  wide
                  feed={props.feed}
                  receivedBytes={props.percent}
                  totalBytes={100}
                  accessibilityLabel={t('host.updates.downloading', 'Downloading')}
                />
              </View>
            ) : undefined
          }
        />
        <ListRow
          key="restart"
          title={
            props.waiting
              ? t('host.updates.waitingStep', 'Waiting until nothing is running')
              : props.phase === 'restarting'
                ? t('host.updates.restartingStep', 'Restarting Orca')
                : t('host.updates.restartOrca', 'Restart Orca')
          }
          leading={downloaded ? running : <View style={styles.pendingDot} />}
        />
      </ListGroup>
      <Text style={styles.note}>{props.note}</Text>
    </>
  )
}

function RestartImpactList(props: { impact: HostOrcaRestartImpact | null }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const agentLabel = useMobileTuiAgentLabels()
  if (!props.impact || props.impact.state === 'loading') {
    return <WaitSpinner style={styles.impactLoading} />
  }
  if (props.impact.state === 'unknown') {
    return (
      <Text style={styles.note}>
        {t(
          'host.updates.impactUnknown',
          'Couldn’t check what’s running there. Agents and terminals Orca runs itself will stop.'
        )}
      </Text>
    )
  }
  const rows = restartRows(props.impact.impact, t, colors.textPrimary, agentLabel)
  if (rows.length === 0) {
    return null
  }
  const shown = rows.length > RESTART_ROWS_SHOWN ? rows.slice(0, RESTART_ROWS_SHOWN - 1) : rows
  const more = rows.length - shown.length
  return (
    <>
      <SectionHeader title={t('host.updates.restartStops', 'Restarting now stops')} />
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {shown.map((row) => (
          <ListRow key={row.key} title={row.title} subtitle={row.subtitle} leading={row.leading} />
        ))}
        {more > 0 ? (
          <ListRow
            key="more"
            title={t('host.updates.moreRestart', '{{number}} more', { number: more })}
          />
        ) : null}
      </ListGroup>
    </>
  )
}

type RestartRow = {
  key: string
  title: string
  subtitle?: string
  leading: ReactNode
}

function restartRows(
  impact: RemoteServerUpdateRestartImpact,
  t: Translate,
  iconColor: string,
  agentLabel: (agent: string) => string
): RestartRow[] {
  const chats: RestartRow[] = impact.chats.map((chat) => {
    const agent = chat.agent ? agentLabel(chat.agent) : null
    return {
      key: chat.sessionId,
      title: chat.title ?? agent ?? t('host.updates.chat', 'Chat'),
      ...(chat.title && agent ? { subtitle: agent } : {}),
      leading: chat.agent ? <MobileAgentIcon agentId={chat.agent} size={20} /> : <View />
    }
  })
  // Not restored afterwards, so each is named by its saved host, like the chats above it.
  const sshTerminals: RestartRow[] = (impact.plainSshTerminals ?? []).map((terminal) => ({
    key: `ssh:${terminal.targetId}`,
    title: terminal.label ?? t('host.updates.sshTerminal', 'SSH terminal'),
    ...(terminal.label ? { subtitle: t('host.updates.sshTerminal', 'SSH terminal') } : {}),
    leading: <SquareTerminal size={18} color={iconColor} />
  }))
  const terminals = impact.terminalPtyIds.length
  return terminals === 0
    ? [...chats, ...sshTerminals]
    : [
        ...chats,
        ...sshTerminals,
        {
          key: 'terminals',
          title:
            terminals === 1
              ? t('host.updates.terminals_one', '{{count}} terminal', { count: terminals })
              : t('host.updates.terminals_other', '{{count}} terminals', { count: terminals }),
          leading: <SquareTerminal size={18} color={iconColor} />
        }
      ]
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: { paddingTop: spacing.sm },
  pendingDot: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  footer: { marginTop: spacing.xl, gap: spacing.xs },
  waitingFooter: { marginTop: spacing.md },
  impactLoading: { paddingVertical: spacing.lg, alignItems: 'center' },
  note: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    ...type.footnote,
    color: colors.textSecondary
  }
}))
