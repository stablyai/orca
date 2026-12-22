import { createContext, memo, useContext, useMemo, type ReactNode } from 'react'
import type { AgentSessionModPlacedRow } from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'
import {
  modPlacedRowTime,
  modRowsStartLoaded
} from '../../../../../src/shared/agent-session/mod-panes/mod-placed-row-time'
import { anchorNativeChatTimedRows } from '../../../../../src/shared/native-chat/transcript/native-chat-timed-row-anchors'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { useThemedStyles } from '../../../theme/themed-styles'
import { MobileModSite } from './MobileModSite'
import { MobileModPlacedContext } from './mobile-mod-contexts'
import { stylesSheet } from './mobile-mod-styles'

const PlacementContext = createContext<ReadonlyMap<
  string,
  readonly AgentSessionModPlacedRow[]
> | null>(null)

/** Finds the shown message each placed row follows, by time. */
export function MobileModPlacement({
  messages,
  ready,
  hasOlder,
  children
}: {
  messages: readonly NativeChatMessage[]
  ready: boolean
  hasOlder: boolean
  children: ReactNode
}): React.JSX.Element {
  const rows = useContext(MobileModPlacedContext)
  const placement = useMemo(() => {
    const timed = (rows ?? []).flatMap((row) => {
      const at = modPlacedRowTime(row, messages)
      return at === null ? [] : [{ key: row.requestId, at, row }]
    })
    if (timed.length === 0) {
      return null
    }
    const noOlder = modRowsStartLoaded(messages, { ready, hasOlder })
    const dated = messages.flatMap((message) =>
      message.timestamp === null ? [] : [{ id: message.id, at: message.timestamp }]
    )
    const byKey = new Map(timed.map(({ key, row }) => [key, row]))
    const placed = new Map<string, AgentSessionModPlacedRow[]>()
    for (const [key, messageId] of anchorNativeChatTimedRows(
      dated,
      timed.map((row) => ({ ...row, noOlder }))
    )) {
      const row = byKey.get(key)
      if (row && messageId !== null) {
        placed.set(messageId, [...(placed.get(messageId) ?? []), row])
      }
    }
    return placed
  }, [rows, messages, ready, hasOlder])
  return <PlacementContext value={placement}>{children}</PlacementContext>
}

/** The rows mods placed after this message, if any. */
export const MobileModPlacedRows = memo(function MobileModPlacedRows({
  messageId
}: {
  messageId: string
}): React.JSX.Element | null {
  const rows = useContext(PlacementContext)?.get(messageId)
  return rows ? (
    <>
      {rows.map((row) => (
        <PlacedRow key={row.requestId} row={row} />
      ))}
    </>
  ) : null
})

function PlacedRow({ row }: { row: AgentSessionModPlacedRow }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const { id, plugin, requestId } = row
  const props = useMemo(() => ({ id, plugin }), [id, plugin])
  return (
    <MobileModSite component="Placed" instanceId={requestId} props={props} style={styles.placed} />
  )
}
