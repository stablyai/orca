import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../pane/ownership/native-chat-view-memory'
import type { ChatApproval } from '#shared/native-chat/input/native-chat-interactive-prompt'
import {
  readNativeChatApprovalChange,
  type NativeChatApprovalChange
} from '#shared/native-chat/input/native-chat-approval-change'
import { readShellApprovalDetail } from '#shared/agent-session/requests/prompts/agent-session-approval-shell-detail'

export type ApprovalDetailKey = string | { sessionId: string }

/** A quiet approval's clamped detail: a shell call's command, its other arguments, and whether Details shows. */
export function useNativeChatApprovalQuietDetail(
  approval: ChatApproval,
  /** A quiet card clamps its detail; a full card shows none here. */
  quiet: boolean,
  memoryKey?: ApprovalDetailKey
): {
  text: string | null
  otherArguments: string | null
  textRef: React.RefObject<HTMLDivElement | null>
  otherArgumentsRef: React.RefObject<HTMLDivElement | null>
  open: boolean
  setOpen: (open: boolean) => void
  showsToggle: boolean
  /** The change the detail writes, previewed until Details opens. */
  change: NativeChatApprovalChange | null
} {
  // The prefix before ':' owns a retention budget. Worker prompts must not evict a session choice.
  const key =
    typeof memoryKey === 'string'
      ? `approval-detail:${memoryKey}`
      : memoryKey && `approval-session-detail:${memoryKey.sessionId}`
  const [open, setOpen] = useNativeChatViewState(key, false, KEPT_PROMPT_VIEWS)
  const [clamped, setClamped] = useState(false)
  const detail = quiet ? (approval.detail ?? null) : null
  const { toolName, description } = approval
  const textRef = useRef<HTMLDivElement>(null)
  const otherArgumentsRef = useRef<HTMLDivElement>(null)
  const shellDetail = useMemo(
    () => (detail === null ? null : readShellApprovalDetail(detail, toolName, description)),
    [detail, toolName, description]
  )
  const text = shellDetail?.command ?? detail
  const otherArguments = shellDetail?.otherArguments ?? null
  useLayoutEffect(() => {
    const nodes = [textRef.current, otherArgumentsRef.current].filter((node) => node !== null)
    if (nodes.length === 0 || open) {
      return undefined
    }
    const measure = (): void =>
      setClamped(nodes.some((node) => node.scrollHeight > node.clientHeight + 1))
    measure()
    // A narrower pane can wrap a short command past the clamp.
    if (typeof ResizeObserver === 'undefined') {
      return undefined
    }
    const observer = new ResizeObserver(measure)
    for (const node of nodes) {
      observer.observe(node)
    }
    return () => observer.disconnect()
  }, [text, otherArguments, open])
  const change = useMemo(
    () => (detail === null || shellDetail ? null : readNativeChatApprovalChange(detail)),
    [detail, shellDetail]
  )
  const showsToggle = text !== null && (open || clamped || change !== null)
  return { change, text, otherArguments, textRef, otherArgumentsRef, open, setOpen, showsToggle }
}
