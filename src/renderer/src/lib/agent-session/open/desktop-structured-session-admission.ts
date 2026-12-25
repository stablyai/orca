import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  StructuredSessionOpenResult,
  StructuredSessionOpenSource
} from '../../../../../shared/agent-session/view/open-structured-agent-session'
import type {
  DesktopInteractionOptions,
  StructuredSessionOpenAdapterDeps
} from './open-existing-structured-session'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { historyChatOpenKey, watchChatOpenIntent } from './chat-open-intent'
import { withChatOpenPickFence } from './chat-open-still-wanted'
import { createBrowseOpenAdmission } from './browse-open-admission'

const activationsInFlight = new Map<
  string,
  {
    current: () => boolean
    result: Promise<StructuredSessionOpenResult>
    join?: (
      options: DesktopInteractionOptions
    ) => (result: StructuredSessionOpenResult) => StructuredSessionOpenResult
  }
>()

export async function runDesktopStructuredSessionAdmission(
  source: StructuredSessionOpenSource,
  owner: RuntimeClientTarget,
  options: DesktopInteractionOptions,
  defaultDeps: StructuredSessionOpenAdapterDeps,
  run: (
    deps: StructuredSessionOpenAdapterDeps,
    capture?: ReturnType<typeof createBrowseOpenAdmission>['activate']
  ) => Promise<StructuredSessionOpenResult>
): Promise<StructuredSessionOpenResult> {
  const key = options.deps?.signal
    ? undefined
    : historyChatOpenKey(source, executionHostIdForStructuredTarget(owner))
  const intent = options.current ? undefined : watchChatOpenIntent(key)
  const pending = key === undefined ? undefined : activationsInFlight.get(key)
  if (pending?.current()) {
    intent?.stop()
    const observe = pending.join?.(options)
    return observe ? pending.result.then(observe) : pending.result
  }
  const { deps, stop: stopPickFence } = withChatOpenPickFence(options.deps ?? defaultDeps, source)
  const baseCurrent = () => deps.current?.() !== false && !intent?.moved()
  const ownCurrent = () => baseCurrent() && options.current?.() !== false
  const admission = options.openingScoped
    ? createBrowseOpenAdmission({ current: ownCurrent, present: options.present })
    : undefined
  const current = () => baseCurrent() && (admission?.current() ?? ownCurrent())
  let initialized = true
  const execute = async (): Promise<StructuredSessionOpenResult> => {
    if (!current()) {
      return { kind: 'superseded' }
    }
    if (options.initialize) {
      initialized = (intent ? intent.navigate(options.initialize) : options.initialize()) !== false
    }
    return initialized
      ? run({ ...deps, current }, admission?.activate)
      : {
          kind: 'failed' as const,
          failure: { reason: 'unreachable' as const, beforeEffects: true }
        }
  }
  const activation = (key === undefined ? execute() : Promise.resolve().then(execute))
    .then(
      (result) => {
        if (!current()) {
          return admission && result.kind === 'failed'
            ? result
            : (admission?.settle({ kind: 'superseded' }) ?? ({ kind: 'superseded' } as const))
        }
        if (initialized) {
          const present = admission?.present ?? options.present
          present(result, owner)
        }
        return admission?.settle(result) ?? result
      },
      (error: unknown) => {
        options.onError?.()
        throw error
      }
    )
    .finally(() => {
      stopPickFence()
      intent?.stop()
      if (key !== undefined && activationsInFlight.get(key)?.result === activation) {
        activationsInFlight.delete(key)
      }
    })
  if (key !== undefined) {
    activationsInFlight.set(key, {
      current,
      result: activation,
      join: admission
        ? (joiner) =>
            admission.join({
              current: () => joiner.current?.() !== false && joiner.deps?.current?.() !== false,
              present: joiner.present
            })
        : undefined
    })
  }
  return admission ? activation.then(admission.forInitiator) : activation
}
