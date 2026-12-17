import {
  reportRetiredSkillResult,
  reportUncertainOutcome
} from '@/components/skills/freshness/skill-update-backup-warnings'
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
import {
  bundledSkillRegistration,
  useBundledSkillRegistration
} from '../runtime/use-bundled-skill-registration'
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
  /** Reruns this host's last install. */
  retry: () => void
}

type InstallAttempt = {
  registration: ReturnType<typeof bundledSkillRegistration>
  request: BundledSkillPlanRequest
  state: BundledSkillInstallState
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
  const registration = useBundledSkillRegistration(target)
  const [attempts, setAttempts] = useState<ReadonlyMap<string, InstallAttempt>>(new Map())
  const attempt = targetKey ? attempts.get(targetKey) : undefined
  const current = attempt?.registration === registration ? attempt : undefined
  const runningRef = useRef(new Map<string, InstallAttempt>())
  const mountedRef = useMountedRef()

  const install = useCallback(
    async (
      skillNames: readonly string[],
      force?: readonly string[]
    ): Promise<BundledSkillInstallState | null> => {
      if (!target || !targetKey || skillNames.length === 0) {
        return null
      }
      const running = runningRef.current.get(targetKey)
      if (
        (running && running.registration === registration) ||
        bundledSkillRegistration(target) !== registration
      ) {
        return null
      }
      const request: BundledSkillPlanRequest = {
        names: [...skillNames],
        ...(force && force.length > 0 ? { force: [...force] } : {})
      }
      const pending: InstallAttempt = { registration, request, state: { kind: 'installing' } }
      runningRef.current.set(targetKey, pending)
      setAttempts((all) => new Map(all).set(targetKey, pending))
      const backupHost = skillBackupHost(target)
      let submittedHome: string | undefined
      let next: BundledSkillInstallState
      try {
        const planned = await planBundledSkillsOnTarget(target, request)
        if (bundledSkillRegistration(target) !== registration) {
          return null
        }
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
            request,
            () => {
              submittedHome = planned.plan.homeDirectory
            }
          )
          next = {
            kind: 'done',
            result,
            summary: summarizeBundledSkillOutcomes(result),
            changes: bundledSkillSetupChanges(planned.plan, result),
            backupHost
          }
        }
      } catch (error) {
        next = { kind: 'failed', message: bundledSkillInstallErrorMessage(error) }
      } finally {
        if (runningRef.current.get(targetKey) === pending) {
          runningRef.current.delete(targetKey)
        }
      }
      if (bundledSkillRegistration(target) !== registration) {
        // An already submitted write can move edits even though the card now belongs to another host.
        if (submittedHome !== undefined && backupHost.kind === 'remote') {
          notifyInstalledAgentSkillsChanged()
          if (next.kind === 'done') {
            reportRetiredSkillResult(next.result, backupHost.name)
          } else {
            reportUncertainOutcome(backupHost.name, submittedHome)
          }
        }
        return null
      }
      if (mountedRef.current) {
        setAttempts((all) => new Map(all).set(targetKey, { registration, request, state: next }))
      }
      if (next.kind !== 'unsupported') {
        // Why also on failure: a partial run can still have placed some skills.
        notifyInstalledAgentSkillsChanged()
        onFinished?.()
      }
      return next
    },
    [mountedRef, onFinished, registration, setAttempts, target, targetKey]
  )

  const lastRequest = current?.request
  const retry = useCallback(() => {
    if (lastRequest?.names) {
      void install(lastRequest.names, lastRequest.force)
    }
  }, [install, lastRequest])

  return {
    state: current?.state ?? IDLE,
    ready: target !== null,
    install,
    retry
  }
}
