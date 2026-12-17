import { bundledSkillSetupAttentionMessage } from '@/components/skills/setup/bundled-skill-setup-result-copy'
import {
  bundledSkillSetupChanges,
  type BundledSkillSetupChanges
} from '@/components/skills/setup/bundled-skill-setup-copy'
import { useCallback, useRef, useState } from 'react'
import {
  bundledSkillInstallAction,
  summarizeBundledSkillOutcomes,
  type BundledSkillResultSummary
} from '../../../../../shared/skills/bundled/bundled-skill-summary'
import type {
  BundledSkillInstallResult,
  BundledSkillPlanRequest
} from '../../../../../shared/skills/bundled/bundled-skill-plan'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import { bundledSkillInstallErrorMessage } from '@/lib/skills/installation/bundled-skill-install-error-message'
import {
  executeBundledSkillsOnTarget,
  planBundledSkillsOnTarget,
  type BundledSkillUnsupportedReason
} from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import { notifyInstalledAgentSkillsChanged } from '../discovery/installed-agent-skill-discovery'
import { useActiveProjectSkillRuntime } from '../runtime/useActiveProjectSkillRuntime'
import { useMountedRef } from '../../useMountedRef'
import {
  skillBackupHost,
  type SkillBackupHost
} from '@/components/skills/freshness/skill-backup-location'

export type BundledSkillInstallState =
  | { kind: 'idle' }
  | { kind: 'installing' }
  | {
      kind: 'done'
      result: BundledSkillInstallResult
      summary: BundledSkillResultSummary
      changes?: BundledSkillSetupChanges
      /** The host this run wrote on, so its backup paths say where they are. */
      backupHost?: SkillBackupHost
    }
  /** An older server ("Update Orca on the server"), or an SSH host no server serves yet. */
  | { kind: 'unsupported'; reason: BundledSkillUnsupportedReason }
  /** The request itself failed; nothing says what reached the disk. */
  | { kind: 'failed'; message: string }

export type BundledSkillInstall = {
  state: BundledSkillInstallState
  /** False while the host the agents run on is unknown. */
  ready: boolean
  /** Resolves to the settled state, or null when nothing started. `force`: paths to Replace. */
  install: (
    skillNames: readonly string[],
    force?: readonly string[]
  ) => Promise<BundledSkillInstallState | null>
  /** Reruns this host's last install, resolving to the settled state or null when none ran. */
  retry: () => Promise<BundledSkillInstallState | null>
  /** Clears settled install output for the current host (e.g. after removing the skill). */
  reset: () => void
}

const IDLE: BundledSkillInstallState = { kind: 'idle' }

/** A failed request, or a run that left something undone: "Needs attention" with Retry. */
export function bundledSkillInstallNeedsAttention(state: BundledSkillInstallState): boolean {
  return state.kind === 'failed' || (state.kind === 'done' && !state.summary.ok)
}

/** Install for every detected agent on the planned owner host; remote installs must never fall back to this client. */
export function useBundledSkillInstall(
  options: { onFinished?: () => void; target?: BundledSkillTarget | null } = {}
): BundledSkillInstall {
  const { onFinished } = options
  const activeTarget = useActiveProjectSkillRuntime().bundledSkillTarget
  const target = options.target === undefined ? activeTarget : options.target
  const targetKey = target ? bundledSkillTargetKey(target) : null
  // Why per target: a result belongs to the host it ran on, not the one focused now.
  const [states, setStates] = useState<ReadonlyMap<string, BundledSkillInstallState>>(new Map())
  // Why per host: an install still running on the previous host must not block this one.
  const runningRef = useRef(new Set<string>())
  const lastRequestRef = useRef(new Map<string, BundledSkillPlanRequest>())
  const mountedRef = useMountedRef()

  const install = useCallback(
    async (
      skillNames: readonly string[],
      force?: readonly string[]
    ): Promise<BundledSkillInstallState | null> => {
      if (!target || !targetKey || skillNames.length === 0) {
        return null
      }
      if (runningRef.current.has(targetKey)) {
        return null
      }
      runningRef.current.add(targetKey)
      const request: BundledSkillPlanRequest = {
        names: [...skillNames],
        ...(force && force.length > 0 ? { force: [...force] } : {})
      }
      lastRequestRef.current.set(targetKey, request)
      const setState = (state: BundledSkillInstallState): void => {
        setStates((current) => new Map(current).set(targetKey, state))
      }
      setState({ kind: 'installing' })
      let next: BundledSkillInstallState
      try {
        const planned = await planBundledSkillsOnTarget(target, request)
        if (planned.kind === 'unsupported') {
          next = { kind: 'unsupported', reason: planned.reason }
        } else if (
          bundledSkillInstallAction(planned.plan).kind === 'attention' ||
          planned.plan.skills.some((entry) =>
            entry.ops.some(
              (op) => request.force?.includes(op.path) && op.kind === 'leave' && !op.replaceable
            )
          )
        ) {
          next = {
            kind: 'failed',
            message: bundledSkillSetupAttentionMessage(planned.plan)
          }
        } else {
          const result = await executeBundledSkillsOnTarget(
            target,
            planned.plan.planDigest,
            request
          )
          next = {
            kind: 'done',
            result,
            summary: summarizeBundledSkillOutcomes(result),
            changes: bundledSkillSetupChanges(planned.plan, result),
            backupHost: skillBackupHost(target)
          }
        }
      } catch (error) {
        next = { kind: 'failed', message: bundledSkillInstallErrorMessage(error) }
      } finally {
        runningRef.current.delete(targetKey)
      }
      if (mountedRef.current) {
        setState(next)
      }
      if (next.kind !== 'unsupported') {
        // Why also on failure: a partial run can still have placed some skills.
        notifyInstalledAgentSkillsChanged()
        onFinished?.()
      }
      return next
    },
    [mountedRef, onFinished, target, targetKey]
  )

  const retry = useCallback(async (): Promise<BundledSkillInstallState | null> => {
    const request = targetKey ? lastRequestRef.current.get(targetKey) : undefined
    return request?.names ? install(request.names, request.force) : null
  }, [install, targetKey])

  const reset = useCallback(() => {
    if (!targetKey) {
      return
    }
    setStates((current) => {
      if (!current.has(targetKey)) {
        return current
      }
      const next = new Map(current)
      next.delete(targetKey)
      return next
    })
  }, [targetKey])

  return {
    state: (targetKey && states.get(targetKey)) || IDLE,
    ready: target !== null,
    install,
    retry,
    reset
  }
}
