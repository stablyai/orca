import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  collapseDuplicateOpenCodeAgents,
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../../../../../shared/agent-launch/picker/opencode-duplicate-picker'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentDetectionTarget } from './useDetectedAgents'

const LOCAL_TARGET: AgentDetectionTarget = { kind: 'local' }

function bothOpenCodeDetected(detectedIds: readonly string[] | null | undefined): boolean {
  return Boolean(detectedIds?.includes('opencode') && detectedIds?.includes('opencode2'))
}

async function readDuplicate(target: AgentDetectionTarget): Promise<OpenCodeDuplicateInstall> {
  if (target.kind === 'ssh') {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  if (target.kind === 'runtime') {
    return callRuntimeRpc<OpenCodeDuplicateInstall>(
      { kind: 'environment', environmentId: target.environmentId },
      'preflight.openCodeDuplicateInstall',
      target.worktreeId ? { worktreeId: target.worktreeId } : undefined,
      { background: true }
    )
  }
  const read = window.api?.preflight?.openCodeDuplicateInstall
  if (!read) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const context = getLocalAgentPreflightContext(
    useAppStore.getState(),
    undefined,
    undefined,
    target.worktreeId
  )
  return read(context)
}

function detectionTargetFrom(
  kind: AgentDetectionTarget['kind'] | undefined,
  targetId: string,
  worktreeId: string
): AgentDetectionTarget | undefined {
  if (kind === 'runtime') {
    return { kind, environmentId: targetId, ...(worktreeId ? { worktreeId } : {}) }
  }
  if (kind === 'ssh') {
    return { kind, connectionId: targetId }
  }
  if (kind === 'local') {
    return { kind, ...(targetId ? { worktreeId: targetId } : {}) }
  }
  return undefined
}

/** Picker-only: both OpenCode ids stay in the detection inventory. */
export function useOpenCodeDuplicateInstall(
  detectedIds: readonly string[] | null | undefined,
  target: AgentDetectionTarget | undefined
): OpenCodeDuplicateInstall {
  const both = bothOpenCodeDetected(detectedIds)
  const [install, setInstall] = useState<OpenCodeDuplicateInstall>(OPENCODE_INSTALL_NOT_DUPLICATE)
  const kind = target?.kind
  const targetId =
    target?.kind === 'runtime'
      ? target.environmentId
      : target?.kind === 'ssh'
        ? target.connectionId
        : target?.kind === 'local'
          ? (target.worktreeId ?? '')
          : ''
  const worktreeId = target?.kind === 'runtime' ? (target.worktreeId ?? '') : ''

  useEffect(() => {
    const resolved = detectionTargetFrom(kind, targetId, worktreeId)
    if (!both || !resolved) {
      setInstall(OPENCODE_INSTALL_NOT_DUPLICATE)
      return
    }
    let cancelled = false
    void readDuplicate(resolved)
      .then((next) => {
        if (!cancelled) {
          setInstall(next?.duplicate ? next : OPENCODE_INSTALL_NOT_DUPLICATE)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInstall(OPENCODE_INSTALL_NOT_DUPLICATE)
        }
      })
    return () => {
      cancelled = true
    }
  }, [both, kind, targetId, worktreeId])

  return both ? install : OPENCODE_INSTALL_NOT_DUPLICATE
}

/** Onboarding lists detected agents; hide the second OpenCode id when they are one install. */
export function useCollapsedOpenCodeDetectedSet(
  detectedIds: readonly TuiAgent[] | null | undefined,
  preferred?: TuiAgent | 'blank' | null
): Set<TuiAgent> {
  const install = useOpenCodeDuplicateInstall(detectedIds, LOCAL_TARGET)
  return useMemo(
    () => new Set(collapseDuplicateOpenCodeAgents(detectedIds ?? [], install, preferred)),
    [detectedIds, install, preferred]
  )
}
