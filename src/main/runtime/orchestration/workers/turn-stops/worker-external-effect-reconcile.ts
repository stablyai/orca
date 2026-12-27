import { errorMessage } from '#shared/errors/error-message'
import type { WorkerExternalEffect } from '#shared/orchestration/workers/worker-quota-recovery'

export type ExternalEffectReconciliationResult = {
  status: 'confirmed' | 'not_started' | 'uncertain'
  reference?: string
  note?: string
}

export type ExternalEffectReconciler = (
  effect: WorkerExternalEffect,
  context: { taskId: string; worktreeId: string | null; dispatchId: string }
) => Promise<ExternalEffectReconciliationResult>

export async function reconcileExternalEffects(
  effects: readonly WorkerExternalEffect[],
  context: { taskId: string; worktreeId: string | null; dispatchId: string },
  reconcile: ExternalEffectReconciler | undefined,
  now: number
): Promise<{
  effects: WorkerExternalEffect[]
  changed: boolean
  uncertain: WorkerExternalEffect[]
}> {
  const updated: WorkerExternalEffect[] = []
  const uncertain: WorkerExternalEffect[] = []
  let changed = false
  const observedAt = new Date(now).toISOString()

  for (const effect of effects) {
    if (effect.status !== 'uncertain') {
      updated.push(effect)
      continue
    }
    if (!reconcile) {
      const note = effect.note ?? 'No reconciler configured for uncertain external side effect.'
      const next: WorkerExternalEffect = { ...effect, status: 'uncertain', note }
      updated.push(next)
      uncertain.push(next)
      continue
    }
    try {
      const verdict = await reconcile(effect, context)
      const next: WorkerExternalEffect = {
        ...effect,
        status: verdict.status,
        observedAt,
        ...(verdict.reference !== undefined ? { reference: verdict.reference } : {}),
        ...(verdict.note !== undefined ? { note: verdict.note } : {})
      }
      if (
        verdict.status !== effect.status ||
        verdict.reference !== effect.reference ||
        verdict.note !== effect.note
      ) {
        changed = true
      }
      updated.push(next)
      if (verdict.status === 'uncertain') {
        uncertain.push(next)
      }
    } catch (error) {
      const next: WorkerExternalEffect = {
        ...effect,
        status: 'uncertain',
        observedAt,
        note: `Reconciliation failed: ${errorMessage(error)}`
      }
      changed = true
      updated.push(next)
      uncertain.push(next)
    }
  }

  return { effects: updated, changed, uncertain }
}
