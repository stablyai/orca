import { useMemo, useState } from 'react'
import type { AgentType } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { withoutPullRequestEventMessages } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-event'
import { noteMobileNativeChatSetupRowsSubset } from '../bot-cards/mobile-native-chat-setup-run'
import { projectMobileNativeChatMessages } from './mobile-native-chat-projection'
import { mobileNativeChatRowTail } from './mobile-native-chat-row-tail'
import {
  foldAutomationRunCards,
  joinsAutomationRunFold
} from '../../../../../../src/shared/native-chat/transcript/native-chat-transcript-projection'

const unchangedByRunFold = new WeakSet<readonly NativeChatMessage[]>()

function hasRunCard(rows: readonly NativeChatMessage[], start: number): boolean {
  for (let index = start; index < rows.length; index++) {
    if (joinsAutomationRunFold(rows[index]!)) {
      return true
    }
  }
  return false
}

function foldProjectedRunCards(rows: NativeChatMessage[]): NativeChatMessage[] {
  const tail = mobileNativeChatRowTail(rows)
  const before = tail?.from.deref()
  // A card added or removed at the end can change an earlier wait.
  const folded =
    tail?.scope === 'all' &&
    before &&
    unchangedByRunFold.has(before) &&
    !hasRunCard(before, tail.kept) &&
    !hasRunCard(rows, tail.kept)
      ? rows
      : foldAutomationRunCards(rows)
  if (folded === rows) {
    unchangedByRunFold.add(rows)
  }
  return folded
}

/** The rows the chat draws. CI result lines leave after projection, so a setting flip rebuilds nothing. */
export function useMobileNativeChatProjection(
  messages: readonly NativeChatMessage[],
  agent: AgentType,
  scope: readonly unknown[],
  showsCiResultLines: boolean,
  /** Rows of refused models the chat got past. */
  hiddenRows: ReadonlySet<string>
): NativeChatMessage[] {
  const projected = useProjectedRows(messages, agent, scope)
  // Across the whole chat: a wait's rows and a run's twin card sit in different fold units.
  const rows = useMemo(() => {
    const folded = foldProjectedRunCards(projected)
    noteMobileNativeChatSetupRowsSubset(folded, projected)
    return folded
  }, [projected])
  return useMemo(() => {
    if (showsCiResultLines && hiddenRows.size === 0) {
      return rows
    }
    const shown = showsCiResultLines ? rows : withoutPullRequestEventMessages(rows)
    const filtered = hiddenRows.size === 0 ? shown : shown.filter((row) => !hiddenRows.has(row.id))
    noteMobileNativeChatSetupRowsSubset(filtered, rows)
    return filtered
  }, [rows, showsCiResultLines, hiddenRows])
}

function useProjectedRows(
  messages: readonly NativeChatMessage[],
  agent: AgentType,
  scope: readonly unknown[]
): NativeChatMessage[] {
  const [state, setState] = useState(() => ({
    scope,
    projection: projectMobileNativeChatMessages(messages, agent)
  }))
  const sameScope =
    scope.length === state.scope.length &&
    scope.every((part, index) => Object.is(part, state.scope[index]))
  if (sameScope && state.projection.input === messages && state.projection.agent === agent) {
    return state.projection.rows
  }
  const projection = projectMobileNativeChatMessages(
    messages,
    agent,
    sameScope ? state.projection : undefined
  )
  setState({ scope, projection })
  return projection.rows
}
