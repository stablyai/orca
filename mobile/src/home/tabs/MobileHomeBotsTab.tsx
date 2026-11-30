import { Bot, Plus } from 'lucide-react-native'
import { useMemo } from 'react'
import { ActivityIndicator, ScrollView, View } from 'react-native'
import { MobileBotsListEnd } from '../../bots/MobileBotsSectionHeader'
import { pairedHostIdOfBotsKey } from '../../bots/host-bots-read'
import { ListGroup } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HomeBotRow, HomeBots, HomeBotsUnavailable } from '../bots/home-bot-rows'
import type { Translate } from '../../i18n/mobile-i18n'
import { homeBotRowsByComputer, MobileHomeBotRows } from '../bots/MobileHomeBotRow'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import {
  MobileSharedAgentRequestRows,
  useSharedAgentRequests
} from '../bots/MobileSharedAgentRequestRows'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { MobileHomeTabHeader, MobileHomeTabHeaderButton } from './MobileHomeTabHeader'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Every bot on every paired computer and the servers they relay, needs-you first. */
export function MobileHomeBotsTab(props: {
  data: MobileHomeData
  bottomInset: number
  /** Absent when no connected computer takes a new bot. */
  onNewBot?: () => void
  onOpenBot: (row: HomeBotRow) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const header = (
    <MobileHomeTabHeader
      title={t('home.tabs.bots', 'Bots')}
      trailing={
        props.onNewBot ? (
          <MobileHomeTabHeaderButton
            icon={Plus}
            accessibilityLabel={t('bots.new.title', 'New bot')}
            onPress={props.onNewBot}
          />
        ) : undefined
      }
    />
  )
  const requests = useSharedAgentRequests(
    useMemo(() => data.hostCatalog.map((host) => host.id), [data.hostCatalog])
  )
  const listed = requests.length > 0
  const notice = useMemo(() => homeBotsNotice(data.bots, t, listed), [data.bots, t, listed])
  const computers = useMemo(() => homeBotRowsByComputer(data.bots.rows), [data.bots.rows])
  if (!data.hostCatalogLoaded) {
    return header
  }
  if (data.hostCatalog.length === 0) {
    return (
      <>
        {header}
        <MobileHomeTabEmpty
          icon={Bot}
          title={t('home.bots.noBotsTitle', 'No bots yet')}
          message={t('home.bots.pairComputer', 'Pair a computer to see its bots here.')}
        />
      </>
    )
  }
  const { rows } = data.bots
  const listStyle = [
    { paddingBottom: props.bottomInset },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]
  return (
    <>
      {header}
      {notice.kind === 'empty' ? (
        <MobileHomeTabEmpty icon={Bot} title={notice.title} message={notice.message} />
      ) : notice.kind === 'update' && notice.entries.length === 1 && notice.entries[0] ? (
        <HostUpdateNotice
          variant="screen"
          feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
          {...homeBotsUpdateTarget(notice.entries[0])}
          bottomInset={props.bottomInset}
        />
      ) : notice.kind === 'update' ? (
        <ScrollView contentContainerStyle={listStyle}>
          <HomeBotsUpdateRows entries={notice.entries} />
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={listStyle}>
          <MobileSharedAgentRequestRows requests={requests} />
          {computers.length > 1 ? (
            computers.map((computer, index) => (
              <View key={computer.placeKey}>
                <View style={styles.computer}>
                  <MobileHomeSectionHeading
                    title={computer.label}
                    count={computer.rows.length}
                    first={index === 0}
                  />
                </View>
                <MobileHomeBotRows rows={computer.rows} onOpen={props.onOpenBot} />
              </View>
            ))
          ) : (
            <MobileHomeBotRows rows={rows} onOpen={props.onOpenBot} />
          )}
          {notice.kind === 'waiting' ? (
            <View style={styles.connecting}>
              <ActivityIndicator size="small" color={colors.textSecondary} />
            </View>
          ) : (
            <>
              {notice.lines.length > 0 ? (
                <MobileBotsListEnd lines={notice.lines} underRows={rows.length > 0} />
              ) : null}
              {notice.updates.length > 0 ? <HomeBotsUpdateRows entries={notice.updates} /> : null}
            </>
          )}
        </ScrollView>
      )}
    </>
  )
}

type HomeBotsNotice =
  | { kind: 'waiting' }
  | { kind: 'empty'; title: string; message: string }
  /** Every computer is too old to list bots: the update notice for each. */
  | { kind: 'update'; entries: readonly HomeBotsUnavailable[] }
  | {
      kind: 'lines'
      lines: { key: string; text: string }[]
      /** Computers too old to list bots, each shown as the update notice under the rows. */
      updates: readonly HomeBotsUnavailable[]
    }

/** What the tab says beside its rows: a wait for a first answer, one empty state when every computer
 *  is too old or switched off, else a quiet line per computer it can't list. */
export function homeBotsNotice(
  bots: Pick<HomeBots, 'rows' | 'unavailable' | 'listable' | 'awaiting'>,
  t: Translate,
  /** Shares offered to this account list above the rows, so the list isn't empty. */
  requests = false
): HomeBotsNotice {
  if (bots.rows.length === 0 && bots.awaiting && !requests) {
    return { kind: 'waiting' }
  }
  const reasons = bots.unavailable
  const only = reasons[0]?.reason
  if (
    bots.rows.length === 0 &&
    !requests &&
    !bots.listable &&
    (only === 'update' || only === 'off') &&
    reasons.every((entry) => entry.reason === only)
  ) {
    return emptyNotice(only, reasons, t)
  }
  const lines = [
    ...(bots.rows.length === 0 && !requests
      ? [{ key: 'no-bots', text: t('bots.list.noBotsYet', 'No bots yet.') }]
      : []),
    ...reasons
      .filter((entry): entry is QuietReason => entry.reason !== 'update')
      .map((entry) => ({ key: `${entry.reason}:${entry.key}`, text: endLine(entry, t) }))
  ]
  return {
    kind: 'lines',
    lines,
    updates: distinct(reasons.filter((entry) => entry.reason === 'update'))
  }
}

// Two computers that share a name are still two; one computer listed twice is one.
function distinct(entries: readonly HomeBotsUnavailable[]): HomeBotsUnavailable[] {
  const seen = new Set<string>()
  return entries.filter((entry) => !seen.has(entry.key) && Boolean(seen.add(entry.key)))
}

/** The paired computer, with its Update; a server is named and its computer updates it. */
function homeBotsUpdateTarget(entry: HomeBotsUnavailable) {
  const hostId = pairedHostIdOfBotsKey(entry.key)
  return entry.desktopLabel === undefined && hostId
    ? { hostId, hostName: entry.label }
    : { serverName: entry.label }
}

function HomeBotsUpdateRows(props: { entries: readonly HomeBotsUnavailable[] }) {
  const t = useMobileTranslation()
  return (
    <ListGroup>
      {props.entries.map((entry) => (
        <HostUpdateNotice
          key={entry.key}
          variant="row"
          feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
          {...homeBotsUpdateTarget(entry)}
        />
      ))}
    </ListGroup>
  )
}

type QuietReason = HomeBotsUnavailable & { reason: 'off' | 'unreachable' }

function endLine(entry: QuietReason, t: Translate): string {
  const host = entry.label
  switch (entry.reason) {
    case 'off':
      return t('bots.list.offEnd', 'Bots are off on {{host}}.', { host })
    case 'unreachable':
      return t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
        host
      })
  }
}

function emptyNotice(
  reason: 'update' | 'off',
  entries: readonly HomeBotsUnavailable[],
  t: Translate
): HomeBotsNotice {
  // Two computers that share a name are still two.
  const one = new Set(entries.map((entry) => entry.key)).size === 1 ? entries[0] : undefined
  if (reason === 'update') {
    return { kind: 'update', entries: distinct(entries) }
  }
  if (!one) {
    return {
      kind: 'empty',
      title: t('home.bots.offManyTitle', 'Bots are off on your computers'),
      message: t(
        'home.bots.offManyBody',
        'To turn them on, open Orca on each computer and go to Settings › Bots › Enable bots.'
      )
    }
  }
  return {
    kind: 'empty',
    title: t('bots.new.botsOffOn', 'Bots are off on {{host}}', { host: one.label }),
    // A server's switch is in its paired computer's Settings › Bots.
    message: one.desktopLabel
      ? t(
          'home.bots.offServerBody',
          'To turn them on, open Orca on {{desktop}} and go to Settings › Bots › Enable bots on {{host}}.',
          { desktop: one.desktopLabel, host: one.label }
        )
      : t(
          'home.bots.offOneBody',
          'To turn them on, open Orca on {{host}} and go to Settings › Bots › Enable bots.',
          { host: one.label }
        )
  }
}

const stylesSheet = themedStyleSheet(() => ({
  // Headings start where the rows' pictures do: the heading's own 4 pt inset plus this.
  computer: { paddingHorizontal: spacing.md },
  connecting: { alignItems: 'center', paddingVertical: spacing.xl, marginTop: 32 }
}))
