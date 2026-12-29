import { useRef, type RefObject } from 'react'
import type { AutomationDraft } from './automation-draft'

export function useAutomationTargetDrafts(original: RefObject<AutomationDraft>) {
  const targetDrafts = useRef(
    new Map<
      string,
      Pick<
        AutomationDraft,
        'setupId' | 'workspaceMode' | 'workspaceId' | 'agentId' | 'reuseSession' | 'baseBranch'
      >
    >()
  )
  return (current: AutomationDraft, patch: Partial<AutomationDraft>): AutomationDraft => {
    const key = (value: AutomationDraft, depth: number) =>
      JSON.stringify([value.setupId, value.workspaceMode, value.workspaceId].slice(0, depth))
    const { setupId, workspaceMode, workspaceId, agentId, reuseSession, baseBranch } = current
    for (const depth of [1, 2, 3]) {
      targetDrafts.current.set(key(current, depth), {
        setupId,
        workspaceMode,
        workspaceId,
        agentId,
        reuseSession,
        baseBranch
      })
    }
    const next = { ...current, ...patch }
    const depth = 'setupId' in patch ? 1 : 'workspaceMode' in patch ? 2 : 3
    return {
      ...current,
      ...(key(next, 3) === key(current, 3)
        ? {}
        : (targetDrafts.current.get(key(next, depth)) ?? patch)),
      baseBranch:
        setupId === next.setupId
          ? baseBranch
          : (targetDrafts.current.get(key(next, 1))?.baseBranch ??
            // Remembered targets are lost when the app is killed.
            (next.setupId === original.current.setupId ? original.current.baseBranch : '')),
      targetEdited: true
    }
  }
}
