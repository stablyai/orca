import { useEffect, useMemo, useRef } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  type VisibleAgentSessionFailure,
  sameAgentSessionFailureFact,
  agentSessionVisibleFailureRows
} from '../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { structuredAgentSessionReplacedStartFailureRowIds } from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'

const NO_FACTS: readonly VisibleAgentSessionFailure[] = []

/** Read start failures only while enabled; retain unchanged facts so streaming cannot rebuild delivery notices. */
export function useStructuredAgentSessionStartFailureFacts(
  items: readonly AgentJournalRenderItem[],
  enabled: boolean,
  submissions?: readonly AgentJournalSubmission[]
): readonly VisibleAgentSessionFailure[] {
  // Failures are status rows, so a streamed reply's text revision keeps the last scan.
  const structure = rowsBesideStreamedText(items)
  const rows = useMemo(() => {
    if (!enabled) {
      return NO_FACTS
    }
    const hiddenRows = submissions
      ? structuredAgentSessionReplacedStartFailureRowIds(structure, submissions)
      : undefined
    return agentSessionVisibleFailureRows(structure, hiddenRows)
  }, [enabled, structure, submissions])
  const previousRef = useRef<readonly VisibleAgentSessionFailure[]>(NO_FACTS)
  const stable = retainFailureRows(previousRef.current, rows)
  useEffect(() => {
    previousRef.current = stable
  }, [stable])
  return stable
}

function retainFailureRows(
  previous: readonly VisibleAgentSessionFailure[],
  rows: readonly VisibleAgentSessionFailure[]
): readonly VisibleAgentSessionFailure[] {
  return previous.length === rows.length &&
    previous.every(
      (row, index) =>
        row.signInAgentName === rows[index].signInAgentName &&
        sameAgentSessionFailureFact(row.fact, rows[index].fact)
    )
    ? previous
    : rows
}
