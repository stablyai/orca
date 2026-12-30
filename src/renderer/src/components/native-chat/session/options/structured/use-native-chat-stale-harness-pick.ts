import { useEffect } from 'react'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  readNativeChatComposerDraft,
  setNativeChatComposerTargetSelection
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatComposerTargetSelection } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { OptimisticHarnessSwitchState } from './native-chat-harness-switch-rpc'

/** Drops a composer pick that no longer applies: picked from another agent, cleared by the host, or
 *  saved in a chat that may not switch now. */
export function useClearStaleHarnessPick(args: {
  switchAllowed: boolean
  watchesPick: boolean
  picked: NativeChatComposerTargetSelection | undefined
  activeAgent: string
  activeOptimistic: OptimisticHarnessSwitchState | null
  scopeKey: string
  stagedTargetSelection: StructuredAgentSessionTargetSelection | null | undefined
  stagedTargetSupported: boolean
}): void {
  const {
    switchAllowed,
    watchesPick,
    picked,
    activeAgent,
    activeOptimistic,
    scopeKey,
    stagedTargetSelection,
    stagedTargetSupported
  } = args
  useEffect(() => {
    // An ordinary chat ignores a pick while switching is off, and an empty draft keeping one would
    // never be deleted. A bot chat that looks ordinary for a moment still has its pick on the host.
    if (!switchAllowed && readNativeChatComposerDraft(scopeKey).targetSelection) {
      setNativeChatComposerTargetSelection(scopeKey, undefined)
    }
  }, [scopeKey, switchAllowed])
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
