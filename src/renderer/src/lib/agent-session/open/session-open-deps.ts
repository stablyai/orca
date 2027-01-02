import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { structuredSessionOpenFeedback } from './activate-ai-vault-structured-session'
import {
  defaultDeps,
  type StructuredSessionOpenAdapterDeps
} from './open-existing-structured-session'
import { revealStructuredSession, type RevealTabPlacement } from './structured-session-restore'

export function sessionOpenDeps(
  signal?: AbortSignal,
  placement?: {
    environmentId: string | null
    sessionId: string
    worktreeId: string
    tabPlacement: RevealTabPlacement
  },
  requireChatShown?: boolean
): (StructuredSessionOpenAdapterDeps & typeof structuredSessionOpenFeedback) | undefined {
  if (!signal && !placement && !requireChatShown) {
    return undefined
  }
  return {
    ...defaultDeps,
    ...structuredSessionOpenFeedback,
    requireChatShown,
    signal,
    current: signal ? () => !signal.aborted : undefined,
    reveal: (target) =>
      revealStructuredSession({
        ...target,
        signal,
        tabPlacement:
          placement?.sessionId === target.sessionId &&
          placement.worktreeId === target.worktreeId &&
          target.target &&
          placement.environmentId === runtimeTargetEnvironmentId(target.target)
            ? placement.tabPlacement
            : undefined
      })
  }
}
