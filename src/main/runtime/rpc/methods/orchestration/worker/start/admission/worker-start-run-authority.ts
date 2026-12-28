import {
  requireOrchestrationAdmission,
  type OrchestrationAdmission
} from '../../../../../../orchestration/addressing/orchestration-admission'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

/** Existing-Run authority is shared; binding/creation and placement remain command effects. */
export function existingWorkerStartRunAdmission<
  R extends { id: string; legacy: number },
  D extends { id: string }
>(
  coordinated: R | undefined,
  runId: string | undefined,
  named: () => R | undefined,
  delegated: () => { creator: D; run: R } | undefined,
  // A granted sender acts only in the Run it names and never coordinates it.
  granted: (runId: string) => R | undefined = () => undefined
): OrchestrationAdmission<{ run: R; creator?: D; granted?: true } | undefined> {
  if (coordinated) {
    const run = runId ? named() : coordinated
    if (!run) {
      const sending = runId ? granted(runId) : undefined
      if (sending) {
        return { kind: 'admitted', value: { run: sending, granted: true } }
      }
      return {
        kind: 'refused',
        error: fenced(`This caller coordinates Run ${coordinated.id}, not ${runId}.`)
      }
    }
    return { kind: 'admitted', value: { run } }
  }
  const helper = delegated()
  if (helper && helper.run.legacy !== 1) {
    if (runId && runId !== helper.run.id) {
      return {
        kind: 'refused',
        error: fenced(
          `This worker's Dispatch ${helper.creator.id} is in Run ${helper.run.id}; it starts helpers only there.`
        )
      }
    }
    return { kind: 'admitted', value: helper }
  }
  const run = runId ? granted(runId) : undefined
  return { kind: 'admitted', value: run ? { run, granted: true } : undefined }
}

function fenced(message: string): OrchestrationError {
  return new OrchestrationError('consumer_fenced', message)
}

export function selectExistingWorkerStartRun<
  R extends { id: string; legacy: number },
  D extends { id: string }
>(
  ...args: Parameters<typeof existingWorkerStartRunAdmission<R, D>>
): { run: R; creator?: D; granted?: true } | undefined {
  return requireOrchestrationAdmission(existingWorkerStartRunAdmission(...args))
}
