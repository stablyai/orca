import { memo } from 'react'
import type { HostInstance } from 'react-native'
import { Columns2, CornerDownRight } from 'lucide-react-native'
import type { Translate } from '../../i18n/mobile-i18n'
import { agentStateLabel } from '../../worktree/agent-lineage/agent-row-display'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import { MobileForkMarkedName } from '../fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../fork/mobile-fork-marked-name'
import {
  isForkedChatTab,
  isPathTitle,
  type MobileSessionTabEntry,
  type MobileSessionTabRow
} from './mobile-session-tab-rows'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import {
  SIDEBAR_MARK_SIZE,
  SidebarRow,
  SidebarRowAsk,
  SidebarRowMark,
  SidebarRowText
} from './MobileSessionSidebarRow'

type PickTab = (tab: MobileSessionTabRow['tab']) => void
type CloseRows = (key: string, rows: readonly MobileSessionTabRow[]) => void
type TabProps = {
  row: MobileSessionTabRow
  current: boolean
  wrapTitle: boolean
  onPick: PickTab
  onCurrentLayout: (row: HostInstance) => void
} & ({ pane: true; iconColor: string } | { pane?: false; closeRows: CloseRows; t: Translate })

const closeLabel = (title: string, t: Translate) =>
  t('session.tabsSheet.closeTab', 'Close {{title}}', { title })

// Keep the same button mounted when a split gains or loses its second pane.
function TabRow(props: TabProps) {
  const { row, current, onPick, onCurrentLayout } = props
  if (props.pane) {
    return (
      <SidebarRow
        accessibilityLabel={[row.title, row.stateWord].filter(Boolean).join(', ')}
        current={current}
        pane
        onPress={() => onPick(row.tab)}
        onCurrentLayout={onCurrentLayout}
      >
        <CornerDownRight size={14} color={props.iconColor} strokeWidth={2} />
        <SidebarRowText title={row.title} unread={false} wrapTitle={props.wrapTitle} />
      </SidebarRow>
    )
  }
  const { t, closeRows } = props
  const forked = isForkedChatTab(row.tab)
  // The fork mark turns the title into a React element before SidebarRowText can check the path.
  const forkedPath = forked && isPathTitle(row.title)
  return (
    <SidebarRow
      accessibilityLabel={[
        forked ? mobileForkAccessibleName(row.title, t) : row.title,
        row.stateWord,
        row.group === 'needs-you' ? row.content : null,
        row.unread ? t('agents.list.unread', 'Unread') : null
      ]
        .filter(Boolean)
        .join(', ')}
      current={current}
      closeLabel={row.botAvatar ? undefined : closeLabel(row.title, t)}
      onPress={() => onPick(row.tab)}
      onClose={row.botAvatar ? undefined : () => closeRows(row.tab.id, [row])}
      onCurrentLayout={onCurrentLayout}
    >
      <SidebarRowMark
        state={row.dotState}
        mark={<MobileSessionTabMark row={row} size={SIDEBAR_MARK_SIZE - 2} />}
      />
      <SidebarRowText
        title={forked ? <MobileForkMarkedName name={row.title} /> : row.title}
        unread={row.unread}
        wrapTitle={props.wrapTitle && row.group !== 'needs-you' && !forkedPath}
      >
        {/* Reserve the second line for a waiting agent’s question. */}
        {row.group === 'needs-you' ? <SidebarRowAsk row={row} /> : null}
      </SidebarRowText>
    </SidebarRow>
  )
}

// Host snapshots recreate even unchanged tabs. Include the full action payload and callbacks.
export const SidebarTabRow = memo(TabRow, areStructurallyEqual)

function SplitRow({
  entry,
  target,
  splitKey,
  onPick,
  closeRows,
  t,
  iconColor
}: {
  entry: Extract<MobileSessionTabEntry<MobileSessionTabRow>, { kind: 'split' }>
  target: MobileSessionTabRow
  splitKey: string
  onPick: PickTab
  closeRows: CloseRows
  t: Translate
  iconColor: string
}) {
  const { panes } = entry
  const splitTitle = panes.map((pane) => pane.title).join(' · ')
  const badgeState = entry.dotState !== 'idle' ? entry.dotState : undefined
  return (
    <SidebarRow
      accessibilityLabel={[
        splitTitle,
        panes.length === 1
          ? t('session.tabsSheet.panes_one', '{{count}} pane', { count: panes.length })
          : t('session.tabsSheet.panes_other', '{{count}} panes', { count: panes.length }),
        badgeState ? agentStateLabel(badgeState, t) : null,
        entry.unread ? t('agents.list.unread', 'Unread') : null
      ]
        .filter(Boolean)
        .join(', ')}
      closeLabel={closeLabel(splitTitle, t)}
      onPress={() => onPick(target.tab)}
      onClose={() => closeRows(splitKey, panes)}
    >
      <SidebarRowMark
        state={badgeState}
        mark={<Columns2 size={SIDEBAR_MARK_SIZE - 2} color={iconColor} strokeWidth={2} />}
      />
      <SidebarRowText
        title={splitTitle}
        unread={entry.unread}
        allowPathTitle={panes.length === 1}
      />
    </SidebarRow>
  )
}

export const SidebarSplitRow = memo(SplitRow, areStructurallyEqual)
