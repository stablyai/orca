import { useMemo } from 'react'
import type { AgentSessionModPlacedRow } from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTimedRow } from '../conversation/slots/native-chat-timed-rows'
import { NativeChatModSite } from './NativeChatModSite'

const NONE: readonly AgentSessionModPlacedRow[] = []

function ModPlacedRow({ row }: { row: AgentSessionModPlacedRow }): React.JSX.Element {
  const { id, plugin, requestId } = row
  const props = useMemo(() => ({ id, plugin }), [id, plugin])
  return (
    <NativeChatModSite component="Placed" instanceId={requestId} props={props}>
      {() => null}
    </NativeChatModSite>
  )
}

type TimedRows = readonly NativeChatTimedRow[]

/** Gives the same array back for the same rows: the list memoizes on it. */
function withOwnRows(own: TimedRows): (rows: TimedRows) => TimedRows {
  let last: { rows: TimedRows; merged: TimedRows } | null = null
  return (rows) => {
    if (own.length === 0) {
      return rows
    }
    if (last?.rows !== rows) {
      last = { rows, merged: [...rows, ...own] }
    }
    return last.merged
  }
}

/** The chat's timed rows with the ones mods put in the conversation (`$.ui.place`) among them. */
export function useNativeChatModPlacedRows(
  placed: readonly AgentSessionModPlacedRow[] = NONE,
  messages: readonly NativeChatMessage[]
): (rows: TimedRows) => TimedRows {
  // Unseen by this host process, as after a resume: the message's own id may name it.
  const unseen = placed.some((row) => row.at === null)
  const dates = unseen ? messages : null
  return useMemo(() => {
    const own = placed.flatMap((row): NativeChatTimedRow[] => {
      const { afterUuid } = row
      const at =
        row.at ??
        dates?.find((message) => afterUuid !== null && message.id.includes(afterUuid))?.timestamp ??
        null
      return at === null
        ? []
        : [{ key: `mod-placed:${row.requestId}`, at, node: <ModPlacedRow row={row} /> }]
    })
    return withOwnRows(own)
  }, [dates, placed])
}
