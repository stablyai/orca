import { useEffect } from 'react'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  readNativeChatComposerDraft,
  setNativeChatComposerTargetSelection
} from '../../../drafts/native-chat-composer-draft-store'
import type { NativeChatComposerTargetSelection } from '../../../drafts/native-chat-composer-draft-storage'
import type { OptimisticHarnessSwitchState } from './native-chat-harness-switch-rpc'

/** Drops a composer pick that no longer applies: picked from another agent, or cleared by the host. */
export function useClearStaleHarnessPick(args: {
  watchesPick: boolean
  picked: NativeChatComposerTargetSelection | undefined
  activeAgent: string
  activeOptimistic: OptimisticHarnessSwitchState | null
  scopeKey: string
  stagedTargetSelection: StructuredAgentSessionTargetSelection | null | undefined
  stagedTargetSupported: boolean
}): void {
  const {
    watchesPick,
    picked,
    activeAgent,
    activeOptimistic,
    scopeKey,
    stagedTargetSelection,
    stagedTargetSupported
  } = args
  useEffect(() => {
    if (!watchesPick || !picked) {
      return
    }
    const staleForAgent = picked.agent === activeAgent || picked.pickedFromAgent !== activeAgent
    const clearedByHost =
      stagedTargetSupported && stagedTargetSelection === null && !activeOptimistic
    if (
      (staleForAgent || clearedByHost) &&
      readNativeChatComposerDraft(scopeKey).targetSelection === picked
    ) {
      setNativeChatComposerTargetSelection(scopeKey, undefined)
    }
  }, [
    activeAgent,
    activeOptimistic,
    picked,
    scopeKey,
    stagedTargetSelection,
    stagedTargetSupported,
    watchesPick
  ])
}
