import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { createUseAgentSessionStartFailureId } from '#shared/agent-session/view/agent-session-start-failure-recovery'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { useMobileStructuredSessionHostExecutionPhase } from '../agent-session/use-mobile-structured-session-host-execution'

const useStartFailureId = createUseAgentSessionStartFailureId({
  useEffect,
  useMemo,
  useSyncExternalStore
})

export function useMobileStartFailureId(
  { items, submissions }: Pick<StructuredAgentSessionState, 'items' | 'submissions'>,
  host: Parameters<typeof useMobileStructuredSessionHostExecutionPhase>[0]
): string | null {
  const phase = useMobileStructuredSessionHostExecutionPhase(host)
  return useStartFailureId({ items, submissions, phase })
}
