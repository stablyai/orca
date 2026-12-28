import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ORCA_UNINSTALL_STEPS,
  type OrcaUninstallFinishAction,
  type OrcaUninstallPlan,
  type OrcaUninstallRunStepArgs,
  type OrcaUninstallStep
} from '../../../../../../shared/uninstall/orca-uninstall-types'
import {
  getOrcaUninstallStepStates,
  markOrcaUninstallStepFailed
} from '../../../../../../shared/uninstall/orca-uninstall-steps'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { mergeOrcaUninstallStepResult } from './orca-uninstall-plan-state'

export type OrcaUninstallPhase = 'idle' | 'reconfirm' | 'running' | 'done'

function reviewPhase(plan: OrcaUninstallPlan): OrcaUninstallPhase {
  const hasResults = ORCA_UNINSTALL_STEPS.some((step) =>
    getOrcaUninstallStepStates(plan, step).some(
      (state) => state === 'removed' || state === 'error' || state === 'kept-shared'
    )
  )
  return hasResults ? 'reconfirm' : 'idle'
}

export type OrcaUninstallModel = {
  plan: OrcaUninstallPlan | null
  loadFailed: boolean
  phase: OrcaUninstallPhase
  runningStep: OrcaUninstallStep | null
  /** `step` or `step:id` keys with a retry in flight. */
  retrying: ReadonlySet<string>
  start: () => void
  retry: (args: OrcaUninstallRunStepArgs) => void
  reload: () => void
  finish: (action: OrcaUninstallFinishAction) => void
}

export function orcaUninstallRetryKey(step: OrcaUninstallStep, id?: string): string {
  return id ? `${step}:${id}` : step
}

const failureDetail = (): string =>
  translate('settings.uninstall.stepFailed', 'Orca could not finish this step.')

/** Main owns cleanup through Settings unmounts. This view observes progress and submits retries. */
export function useOrcaUninstall(): OrcaUninstallModel {
  const mountedRef = useMountedRef()
  const [plan, setPlan] = useState<OrcaUninstallPlan | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [phase, setPhase] = useState<OrcaUninstallPhase>('idle')
  const [runningStep, setRunningStep] = useState<OrcaUninstallStep | null>(null)
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(() => new Set())
  const loadGeneration = useRef(0)
  const planRef = useRef<OrcaUninstallPlan | null>(null)

  const applyPlan = useCallback((next: OrcaUninstallPlan): void => {
    planRef.current = next
    setPlan(next)
  }, [])

  const review = useCallback(
    (next: OrcaUninstallPlan) => {
      applyPlan(next)
      setRunningStep(null)
      setRetrying(new Set())
      setPhase(reviewPhase(next))
      toast.info(
        translate(
          'settings.uninstall.planChanged',
          'The uninstall plan changed. Review it and confirm again.'
        )
      )
    },
    [applyPlan]
  )

  const reload = useCallback((): void => {
    const generation = ++loadGeneration.current
    setLoadFailed(false)
    window.api.orcaUninstall.getPlan().then(
      (next) => {
        if (mountedRef.current && generation === loadGeneration.current) {
          applyPlan(next)
          setPhase(next.completed ? 'done' : reviewPhase(next))
        }
      },
      (error) => {
        console.error('[uninstall] failed to read the uninstall plan:', error)
        if (mountedRef.current && generation === loadGeneration.current) {
          setLoadFailed(true)
        }
      }
    )
  }, [applyPlan, mountedRef])

  useEffect(() => {
    reload()
  }, [reload])

  const start = useCallback((): void => {
    const planId = plan?.planId
    if (!planId || (phase !== 'idle' && phase !== 'reconfirm')) {
      return
    }
    loadGeneration.current += 1
    setPhase('running')
    void (async () => {
      let committed: Awaited<ReturnType<typeof window.api.orcaUninstall.commitPlan>>
      try {
        committed = await window.api.orcaUninstall.commitPlan(planId, (next, step) => {
          if (mountedRef.current) {
            applyPlan(next)
            setRunningStep(step)
          }
        })
      } catch (error) {
        console.error('[uninstall] failed to validate uninstall plan:', error)
        if (mountedRef.current) {
          setRunningStep(null)
          toast.error(failureDetail())
          setLoadFailed(true)
          setPhase(reviewPhase(plan))
        }
        return
      }
      if (!mountedRef.current) {
        return
      }
      if (committed.status === 'reconfirm') {
        review(committed.plan)
        return
      }
      applyPlan(committed.plan)
      setRunningStep(null)
      setPhase('done')
    })()
  }, [applyPlan, mountedRef, phase, plan, review])

  const reloadIfExpired = useCallback(
    (error: unknown, planId: string) => {
      if (
        mountedRef.current &&
        planRef.current?.planId === planId &&
        String(error).endsWith('Uninstall plan expired. Refresh and confirm again.')
      ) {
        reload()
      }
    },
    [mountedRef, reload]
  )

  const retry = useCallback(
    (args: OrcaUninstallRunStepArgs): void => {
      const planId = plan?.planId
      if (!planId || phase !== 'done') {
        return
      }
      const keys = args.only?.map((id) => orcaUninstallRetryKey(args.step, id)) ?? [
        orcaUninstallRetryKey(args.step)
      ]
      setRetrying((prev) => new Set([...prev, ...keys]))
      const fold = (update: (current: OrcaUninstallPlan) => OrcaUninstallPlan): void => {
        if (mountedRef.current && planRef.current?.planId === planId) {
          // Into the latest plan, since retries can finish out of order.
          applyPlan(update(planRef.current))
        }
      }
      window.api.orcaUninstall
        .runStep({ ...args, planId })
        .then(
          (next) => {
            if (!mountedRef.current || planRef.current?.planId !== planId) {
              return
            }
            if (next.status === 'reconfirm') {
              review(next.plan)
              return
            }
            fold((current) => mergeOrcaUninstallStepResult(current, next.plan, args))
          },
          (error) => {
            console.error(`[uninstall] retry of ${args.step} failed:`, error)
            fold((current) => markOrcaUninstallStepFailed(current, args, failureDetail()))
            reloadIfExpired(error, planId)
          }
        )
        .finally(() => {
          if (mountedRef.current) {
            setRetrying((prev) => new Set([...prev].filter((key) => !keys.includes(key))))
          }
        })
    },
    [applyPlan, mountedRef, phase, plan, reloadIfExpired, review]
  )

  const finish = useCallback(
    (action: OrcaUninstallFinishAction): void => {
      const planId = plan?.planId
      if (!planId || phase !== 'done') {
        return
      }
      window.api.orcaUninstall
        .finish(action, planId)
        .then((updated) => {
          if (!updated || !mountedRef.current || planRef.current?.planId !== planId) {
            return
          }
          if (updated.planId === planId) {
            applyPlan(updated)
          } else {
            review(updated)
          }
        })
        .catch((error) => {
          console.error(`[uninstall] finish(${action}) failed:`, error)
          toast.error(translate('settings.uninstall.finishFailed', 'Orca could not do that.'))
          reloadIfExpired(error, planId)
        })
    },
    [applyPlan, mountedRef, phase, plan, reloadIfExpired, review]
  )

  return { plan, loadFailed, phase, runningStep, retrying, start, retry, reload, finish }
}
