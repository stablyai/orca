// Consume pending local chat focus intents when a main-owned layout frame lists the target tab.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { isStructuredAgentSessionHostTabId } from '../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { findTabByIdOrChatAlias } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import {
  clearWebSessionFocusIntent,
  peekWebSessionFocusIntent,
  resolveWebSessionVisibleTabId
} from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import type { AppState } from '../../types'
import { tabActivationPatch } from './tabs-focus-actions'
import { endsPreviewHere } from './preview-tab-promotion'
import { buildActiveSurfacePatch, buildWorktreeActiveSurfacePatch } from './tabs-surface'

export type FocusedChatTabSelection = {
  worktreeId: string
  tabId: string
}

const LOCAL_CHAT_FOCUS_OWNER = { environmentId: LOCAL_STRUCTURED_SESSION_OWNER } as const

/** Drop unfulfilled frame-path focus intents after this window so a failed launch cannot fire later. */
export const FRAME_CHAT_FOCUS_INTENT_TTL_MS = 15_000

function focusedChatTabSelectionPatch(
  state: AppState,
  intent: FocusedChatTabSelection
): Partial<AppState> {
  const { worktreeId, tabId } = intent
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  if (!tab) {
    return {}
  }
  const selected = tabActivationPatch(
    state,
    tab,
    worktreeId,
    { preservePreview: true, recordFocus: false },
    endsPreviewHere(state, worktreeId)
  )
  const withGroup = { ...state, ...selected }
  return {
    ...selected,
    ...(state.activeWorktreeId === worktreeId
      ? buildActiveSurfacePatch(withGroup, worktreeId, tab.groupId)
      : buildWorktreeActiveSurfacePatch(withGroup, worktreeId, tab.groupId))
  }
}

/** Consumes pending local chat focus intents whose target tab just appeared in a rebuilt frame. */
export function withPendingChatFocusSelections(
  before: AppState,
  patch: Partial<AppState>,
  rebuiltWorkspaces: readonly string[]
): { patch: Partial<AppState>; taken: FocusedChatTabSelection[] } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || rebuiltWorkspaces.length === 0) {
    return { patch, taken: [] }
  }
  let next: Partial<AppState> = patch
  const taken: FocusedChatTabSelection[] = []
  const now = Date.now()
  for (const worktreeId of rebuiltWorkspaces) {
    const intent = peekWebSessionFocusIntent(LOCAL_CHAT_FOCUS_OWNER, worktreeId)
    if (!intent || !isStructuredAgentSessionHostTabId(intent.hostTabId)) {
      continue
    }
    if (
      intent.recordedAt !== undefined &&
      now - intent.recordedAt > FRAME_CHAT_FOCUS_INTENT_TTL_MS
    ) {
      clearWebSessionFocusIntent(LOCAL_CHAT_FOCUS_OWNER, worktreeId)
      continue
    }
    const currentVisibleTabId = resolveWebSessionVisibleTabId(before, worktreeId)
    if (
      intent.expectedCurrentLocalTabId !== undefined &&
      intent.expectedCurrentLocalTabId !== currentVisibleTabId
    ) {
      clearWebSessionFocusIntent(LOCAL_CHAT_FOCUS_OWNER, worktreeId)
      continue
    }
    const candidateState = { ...before, ...next }
    const tab = findTabByIdOrChatAlias(
      candidateState.unifiedTabsByWorktree[worktreeId],
      intent.hostTabId
    )
    if (!tab) {
      continue
    }
    clearWebSessionFocusIntent(LOCAL_CHAT_FOCUS_OWNER, worktreeId)
    const selection: FocusedChatTabSelection = { worktreeId, tabId: tab.id }
    const selected = focusedChatTabSelectionPatch(candidateState, selection)
    if (Object.keys(selected).length > 0) {
      taken.push(selection)
      next = { ...next, ...selected }
    }
  }
  return { patch: next, taken }
}

/** `state` with each of `taken`'s focused chat tabs selected, as the frame that took them selects it. */
export function withFocusedChatTabsSelected(
  state: AppState,
  taken: readonly FocusedChatTabSelection[]
): AppState {
  return taken.reduce<AppState>(
    (next, intent) => ({ ...next, ...focusedChatTabSelectionPatch(next, intent) }),
    state
  )
}
