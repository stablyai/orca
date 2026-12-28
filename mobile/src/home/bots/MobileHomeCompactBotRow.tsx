import { memo, type ReactNode } from 'react'
import { Users } from 'lucide-react-native'
import { MobileBotRowView } from '../../bots/MobileBotRowView'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState, MobileHomeBotFace } from './MobileHomeBotFace'
import { useHomeBotRowLimit } from './MobileHomeBotRow'
import { pinPlaceLabel, type PinnableProps } from './use-home-bot-pins'

type MobileHomeCompactBotRowProps = {
  row: HomeBotRow
  askingBotIds: ReadonlySet<string>
  nameComputer?: boolean
  place?: PinnableProps['place']
  onPin: PinnableProps['onPin']
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  /** Optional quiet label rendered at the right end of line 1 (e.g. source tag). */
  titleTrailing?: ReactNode
  /** Optional compact mark rendered immediately after the title (and after shared Users icon if any). */
  titleMarkExtra?: ReactNode
  /** Optional screen-reader action on the row itself (e.g. expand/collapse child workers). */
  accessibilityAction?: { label: string; run: () => void; expanded: boolean }
  /** Force muted/dimmed title presentation (e.g. inactive bots section). */
  dimmed?: boolean
}

/**
 * Flush-left bot row reusing MobileBotRowView + MobileHomeBotFace with no dividers,
 * optional titleMarkExtra (worker count toggle), optional titleTrailing (source tag),
 * and long-press pinning.
 */
function MobileHomeCompactBotRowComponent(props: MobileHomeCompactBotRowProps) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const colors = useMobileColors()
  const { row, askingBotIds, onPin, onOpen } = props
  const { limitText, previewPaneKey } = useHomeBotRowLimit(row, intlLocale)
  const state = botFaceState(row, askingBotIds, row.needsYou > 0)
  const said =
    limitText ?? (row.kind === 'bot' && row.lineText !== undefined ? row.lineText : row.preview)
  const preview =
    (props.nameComputer || row.offline) && row.kind !== 'shared'
      ? [row.hostLabel, said].filter(Boolean).join(' · ')
      : said
  const pinLabel = pinPlaceLabel(props.place, t) ?? undefined
  const sharedMark =
    row.kind === 'shared' ? (
      <Users size={14} color={colors.textSecondary} accessibilityLabel={row.preview} />
    ) : null
  const titleMark =
    sharedMark && props.titleMarkExtra ? (
      <>
        {sharedMark}
        {props.titleMarkExtra}
      </>
    ) : (
      (sharedMark ?? props.titleMarkExtra ?? null)
    )

  return (
    <MobileBotRowView
      avatar={<MobileHomeBotFace row={row} state={state} size="row" stopped={limitText !== null} />}
      title={row.title}
      strong={state === 'ask' || row.unread}
      unread={row.unread}
      preview={preview}
      accessibilityContext={pinLabel}
      age={row.age}
      dimmed={state === 'asleep' || props.dimmed === true}
      divider={false}
      onPress={() => onOpen(row, previewPaneKey)}
      onLongPress={() => {
        triggerMediumImpact()
        onPin.open(row.key)
      }}
      titleMark={titleMark}
      titleTrailing={props.titleTrailing ?? null}
      accessibilityAction={props.accessibilityAction}
    />
  )
}

function areAccessibilityActionsEqual(
  prev: MobileHomeCompactBotRowProps['accessibilityAction'],
  next: MobileHomeCompactBotRowProps['accessibilityAction']
): boolean {
  if (prev === next) {
    return true
  }
  if (!prev || !next) {
    return false
  }
  return prev.label === next.label && prev.expanded === next.expanded && prev.run === next.run
}

function areCompactBotRowPropsEqual(
  prev: MobileHomeCompactBotRowProps,
  next: MobileHomeCompactBotRowProps
): boolean {
  return (
    Object.is(prev.titleTrailing, next.titleTrailing) &&
    Object.is(prev.titleMarkExtra, next.titleMarkExtra) &&
    areAccessibilityActionsEqual(prev.accessibilityAction, next.accessibilityAction) &&
    Object.is(prev.askingBotIds, next.askingBotIds) &&
    prev.nameComputer === next.nameComputer &&
    prev.dimmed === next.dimmed &&
    prev.onPin === next.onPin &&
    prev.onOpen === next.onOpen &&
    areStructurallyEqual(prev.place, next.place) &&
    areStructurallyEqual(prev.row, next.row)
  )
}

export const MobileHomeCompactBotRow = memo(
  MobileHomeCompactBotRowComponent,
  areCompactBotRowPropsEqual
)
