import {
  reportPreservedEdits,
  reportUncertainOutcome
} from '@/lib/skills/presentation/skill-update-backup-warnings'
import { bundledSkillSetupAttentionMessage } from '@/lib/skills/presentation/bundled-skill-setup-result-copy'
import {
  bundledSkillReplaceConfirmation,
  bundledSkillSetupChanges,
  type BundledSkillSetupChanges
} from '@/lib/skills/presentation/bundled-skill-setup-copy'
import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue,
  type ConfirmationDialogOptions
} from '@/lib/confirmation/confirmation-dialog-context'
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
import { useMountedRef } from '../../useMountedRef'
import {
  skillBackupHost,
  type SkillBackupHost
} from '@/lib/skills/presentation/skill-backup-location'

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

/** What a Replace turns on besides the copy; it waits until the user agrees to the move. */
export type BundledSkillReplaceSetup = {
  run: () => void | Promise<void>
  /** False once the user changed or left the choices they pressed Replace with. */
  isCurrent?: () => boolean
}

export type BundledSkillInstall = {
  state: BundledSkillInstallState
  /** False while the host the agents run on is unknown. */
  ready: boolean
  /** Resolves to the settled state, or null when nothing ran. `force`: paths to Replace, asked first. */
  install: (
    skillNames: readonly string[],
    force?: readonly string[],
    setup?: BundledSkillReplaceSetup
  ) => Promise<BundledSkillInstallState | null>
  /** Reruns this host's last install, or clears a Replace whose setup never finished. */
  retry: () => void
}

type InstallAttempt = {
  registration: ReturnType<typeof bundledSkillRegistration>
  /** Null when a Replace failed before its setup finished: repeating it could apply old choices. */
  request: BundledSkillPlanRequest | null
  state: BundledSkillInstallState
}

const IDLE: BundledSkillInstallState = { kind: 'idle' }

/** A failed request, or a run that left something undone: "Needs attention" with Retry. */
export function bundledSkillInstallNeedsAttention(state: BundledSkillInstallState): boolean {
  return state.kind === 'failed' || (state.kind === 'done' && !state.summary.ok)
}

/** Asks before copies move, then runs the setup; false when the user's answer or choices stop it. */
async function approveReplace(options: {
  question: ConfirmationDialogOptions | null
  confirm: ConfirmationDialogContextValue
  setup: BundledSkillReplaceSetup | undefined
  isCurrent: () => boolean
  hostChanged: () => boolean
}): Promise<boolean> {
  const { question, confirm, setup, isCurrent, hostChanged } = options
  // Why only with setup: a retry whose copies already moved still has work to finish.
  if (setup && (!question || !isCurrent())) {
    return false
  }
  if (question && !(await confirm(question))) {
    return false
  }
  // The caller reports a changed host.
  if (setup && !hostChanged()) {
    if (!isCurrent()) {
      return false
    }
    await setup.run()
  }
  return true
}

/** Install for every detected agent on the planned owner host; remote installs must never fall back to this client. */
export function useBundledSkillInstall(options: {
  onFinished?: () => void
  target: BundledSkillTarget | null
}): BundledSkillInstall {
  const { onFinished, target } = options
  const targetKey = target ? bundledSkillTargetKey(target) : null
  const registration = useBundledSkillRegistration(target)
  const [attempts, setAttempts] = useState<ReadonlyMap<string, InstallAttempt>>(new Map())
  const attempt = targetKey ? attempts.get(targetKey) : undefined
  const current = attempt?.registration === registration ? attempt : undefined
  const runningRef = useRef(new Map<string, InstallAttempt>())
  const mountedRef = useMountedRef()
  const confirm = useConfirmationDialog()

  const install = useCallback(
    async (
      skillNames: readonly string[],
      force?: readonly string[],
      setup?: BundledSkillReplaceSetup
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
      const hostChanged = (): boolean => bundledSkillRegistration(target) !== registration
      const stop = (): null => {
        setAttempts((all) =>
          all.get(targetKey) === pending
            ? new Map(all).set(targetKey, attempt ?? { ...pending, state: IDLE })
            : all
        )
        return null
      }
      let setupPending = setup !== undefined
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
          if (request.force) {
            const approved = await approveReplace({
              question: bundledSkillReplaceConfirmation(planned.plan, backupHost),
              confirm,
              setup,
              isCurrent: () => mountedRef.current && setup?.isCurrent?.() !== false,
              hostChanged
            })
            if (!approved) {
              return stop()
            }
            setupPending = false
            if (hostChanged()) {
              toast.error(
                translate(
                  'auto.lib.dropFailureReason.hostUnreachable',
                  'The connection to the host changed or dropped. Try again.'
                )
              )
              return stop()
            }
          }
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
            reportPreservedEdits(next.result, backupHost.name)
          } else {
            reportUncertainOutcome(backupHost.name, submittedHome)
          }
        }
        return null
      }
      if (mountedRef.current) {
        setAttempts((all) =>
          new Map(all).set(targetKey, {
            registration,
            request: setupPending ? null : request,
            state: next
          })
        )
      }
      if (next.kind !== 'unsupported') {
        // Why also on failure: a partial run can still have placed some skills.
        notifyInstalledAgentSkillsChanged()
        onFinished?.()
      }
      return next
    },
    [attempt, confirm, mountedRef, onFinished, registration, setAttempts, target, targetKey]
  )

  const lastRequest = current?.request
  const retry = useCallback(() => {
    if (lastRequest?.names) {
      void install(lastRequest.names, lastRequest.force)
      return
    }
    setAttempts((all) => new Map([...all].filter(([key]) => key !== targetKey)))
  }, [install, lastRequest, targetKey])

  return {
    state: current?.state ?? IDLE,
    ready: target !== null,
    install,
    retry
  }
}
