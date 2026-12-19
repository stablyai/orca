import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { openExistingStructuredSession } from '@/lib/agent-session/open/open-existing-structured-session'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { NativeChatCitation } from '../../../../../../shared/native-chat/input/quotes/native-chat-citation'

export type NativeChatCitationTarget = {
  citation: NativeChatCitation
  /** The jump came from the keyboard, so the passage it lands on takes focus. */
  focus: boolean
}

/** A jump no chat picked up in this long was never shown: its quote keeps its snapshot and nothing moves. */
const TARGET_TTL_MS = 10_000

const expiries = new WeakMap<NativeChatCitationTarget, ReturnType<typeof setTimeout>>()

/** One jump at a time; each request is its own object, so the same quote jumps again. */
export const useNativeChatCitationTarget = create<{ target: NativeChatCitationTarget | null }>()(
  () => ({ target: null })
)

export function consumeNativeChatCitationTarget(target: NativeChatCitationTarget): void {
  if (useNativeChatCitationTarget.getState().target === target) {
    clearTimeout(expiries.get(target))
    useNativeChatCitationTarget.setState({ target: null })
  }
}

/** A chat that picked the jump up keeps it until the jump settles, however long its history takes to load. */
export function holdNativeChatCitationTarget(target: NativeChatCitationTarget): void {
  clearTimeout(expiries.get(target))
  expiries.delete(target)
}

/** A held jump no chat is following any more expires like any unpicked one. */
export function releaseNativeChatCitationTarget(target: NativeChatCitationTarget): void {
  if (useNativeChatCitationTarget.getState().target === target && !expiries.has(target)) {
    expiries.set(
      target,
      setTimeout(() => consumeNativeChatCitationTarget(target), TARGET_TTL_MS)
    )
  }
}

function offer(target: NativeChatCitationTarget): void {
  useNativeChatCitationTarget.setState({ target })
  releaseNativeChatCitationTarget(target)
}

function missing(): void {
  toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
}

/** The chat's workspace is where the jump lands, so a chat in another one brings its workspace along. */
function revealCitationWorkspace(worktreeId: string): void {
  if (useAppStore.getState().activeWorktreeId !== worktreeId) {
    activateAndRevealWorkspace(worktreeId, { providesInitialSurface: true })
  }
}

/** Jumps to the passage a quote came from, opening the chat that holds it when it is not shown. */
export function requestNativeChatCitationJump(citation: NativeChatCitation, focus: boolean): void {
  const target: NativeChatCitationTarget = { citation, focus }
  const tabs = useAppStore.getState().unifiedTabsByWorktree
  for (const [worktreeId, candidates] of Object.entries(tabs)) {
    const tab = candidates.find(
      (candidate) => isStructuredTab(candidate) && candidate.entityId === citation.sessionId
    )
    if (tab && activateStructuredAgentSessionTab({ worktreeId, tabId: tab.id })) {
      // A chat still being opened for an earlier jump must not come back and replace this one.
      cancelPendingChatOpen()
      revealCitationWorkspace(worktreeId)
      offer(target)
      return
    }
  }
  // A jump still waiting for another chat to open must not land while this one is being opened.
  const waiting = useNativeChatCitationTarget.getState().target
  if (waiting) {
    consumeNativeChatCitationTarget(waiting)
  }
  let presented = false
  void openExistingStructuredSession(
    { workspaceId: useAppStore.getState().activeWorktreeId ?? '', sessionId: citation.sessionId },
    {
      present: (outcome, result) => {
        presented = true
        if (outcome === 'activated' && result.kind === 'opened') {
          revealCitationWorkspace(result.target.worktreeId)
          offer(target)
        } else {
          missing()
        }
      }
    }
  )
    .then((outcome) => {
      // A press that joined an open already in flight is never presented. Only one jump is
      // pending at a time, so the press that came last is the one that lands.
      if (!presented && outcome === 'activated') {
        offer(target)
      }
    })
    .catch(missing)
}
