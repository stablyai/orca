import { useEffect, useState } from 'react'
import { openStatelessCalls } from '#shared/native-chat/tools/native-chat-tool-pairs'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolCallBlock
} from '#shared/native-chat/native-chat-types'
import { isCodexCollabToolRowName } from '#shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'

/** A call's words stay at least this long; calls that start meanwhile wait, and only the last shows. */
const CALL_STANDS_MS = 1000

type ShownCall = { key: string; stands: boolean }

/** The call a live run's one line names. It changes only for a newer call, never for a pause: replayed
 *  on real sessions that redrew the line half as often as following each start and end. */
export function useNativeChatShownCall(
  work: readonly NativeChatBlock[],
  live: boolean
): { call: NativeChatToolCallBlock; key: string; running: boolean } | undefined {
  const [shown, setShown] = useState<ShownCall | null>(null)
  const calls = live ? work.filter(isNamedCall) : []
  const open = calls.some((call) => call.state === undefined)
    ? new Set(openStatelessCalls(work))
    : undefined
  const isRunning = (call: NativeChatToolCallBlock): boolean =>
    call.state === 'running' || open?.has(call) === true
  const keyOf = (call: NativeChatToolCallBlock): string => call.callId ?? `at:${work.indexOf(call)}`
  const current = shown ? calls.find((call) => keyOf(call) === shown.key) : undefined
  // Of several running at once, the one already named stays.
  const wanted =
    current && isRunning(current) ? current : (calls.findLast(isRunning) ?? calls.at(-1))
  const wantedKey = wanted && keyOf(wanted)
  const waits = current !== undefined && wanted !== current && shown?.stands === true
  if (wantedKey !== undefined && !waits && wantedKey !== shown?.key) {
    setShown({ key: wantedKey, stands: true })
  }
  const shownKey = shown?.key
  useEffect(() => {
    if (shownKey === undefined) {
      return
    }
    const timer = window.setTimeout(
      () => setShown((now) => (now?.key === shownKey ? { ...now, stands: false } : now)),
      CALL_STANDS_MS
    )
    return () => window.clearTimeout(timer)
  }, [shownKey])
  const call = waits ? current : wanted
  return call && { call, key: keyOf(call), running: isRunning(call) }
}

/** A subagent has a row of its own. */
function isNamedCall(block: NativeChatBlock): block is NativeChatToolCallBlock {
  return isToolCallBlock(block) && !isCodexCollabToolRowName(block.name)
}
