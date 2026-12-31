import type { RuntimeKey } from '../construction/runtime-key'

const resumes = new WeakMap<object, PromiseWithResolvers<void>>()

export type WindowOwnershipResumeRuntime = {
  parts?: {
    window?: {
      windowOwnership?: {
        isFrozenForQuit: () => boolean
      } | null
    }
  }
}

/** One signal per runtime and freeze, including installer staging before Electron starts quitting. */
export function pendingWindowOwnershipResume(
  runtime: WindowOwnershipResumeRuntime
): Promise<void> | undefined {
  if (!runtime.parts?.window?.windowOwnership?.isFrozenForQuit()) {
    return undefined
  }
  let resume = resumes.get(runtime)
  if (!resume) {
    resume = Promise.withResolvers<void>()
    resumes.set(runtime, resume)
  }
  return resume.promise
}

export function notifyWindowOwnershipResumed(runtime: RuntimeKey): void {
  resumes.get(runtime)?.resolve()
  resumes.delete(runtime)
}
