import { useRef, type RefObject } from 'react'
import type { AutomationDraft } from './automation-draft'

export function useAutomationTargetDrafts(original: RefObject<AutomationDraft>, isNew: boolean) {
  const targetDrafts = useRef(
    new Map<
      string,
      Pick<
        AutomationDraft,
        | 'setupId'
        | 'workspaceMode'
        | 'workspaceId'
        | 'agentId'
        | 'reuseSession'
        | 'baseBranch'
        | 'setupDecision'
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
        baseBranch,
        setupDecision: current.setupDecision
      })
    }
    const next = { ...current, ...patch }
    const depth = 'setupId' in patch ? 1 : 'workspaceMode' in patch ? 2 : 3
    const remembered = targetDrafts.current.get(key(next, 1))
    return {
      ...current,
      ...(key(next, 3) === key(current, 3)
        ? {}
        : (targetDrafts.current.get(key(next, depth)) ?? patch)),
      baseBranch:
        setupId === next.setupId
          ? baseBranch
          : (remembered?.baseBranch ??
            // Remembered targets are lost when the app is killed.
            (next.setupId === original.current.setupId ? original.current.baseBranch : '')),
      setupDecision:
        isNew && setupId !== next.setupId
          ? (remembered?.setupDecision ?? 'inherit')
          : current.setupDecision,
      targetEdited: true
    }
  }
}
