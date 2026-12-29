import type { WorktreeCreatePhase } from '#shared/worktree/creation/create-timing-vocabulary'
import { hasActiveTraceSink, startSpan, withSpan } from './tracer'

type CreatePhase =
  | WorktreeCreatePhase
  | 'handler'
  | 'resolve_repo'
  | 'plugin_hook'
  | 'load_startup'
  | 'resolve_startup'
  | 'resolve_parent'
  | 'load_checkout'
  | 'read_hooks'
  | 'resolve_username'
  | 'resolve_base'
  | 'resolve_tracking_base'
  | 'terminals'

const attributes = { kind: 'worktree', 'worktree.flow': 'runtime' }
// Create errors can include a repository path, branch name or plugin input.
const CREATE_FAILURE = 'workspace creation failed'

export function traceCreateGroup<T>(group: 'rpc' | 'managed', run: () => Promise<T>): Promise<T> {
  if (!hasActiveTraceSink()) {
    return run()
  }
  return withSpan(
    `worktree.create.${group}`,
    async (span) => {
      try {
        return await run()
      } catch (error) {
        span.fail(CREATE_FAILURE)
        throw error
      }
    },
    { attributes }
  )
}

export function traceCreate<T, Args extends unknown[]>(
  phase: CreatePhase,
  run: (...args: Args) => T,
  ...args: Args
): T {
  if (!hasActiveTraceSink()) {
    return run(...args)
  }
  const span = startSpan(`worktree.create.${phase}`, { attributes })
  try {
    const result = run(...args)
    if (result instanceof Promise) {
      // Keep the original promise so project registration still immediately follows resolution.
      void result.then(
        () => span.end(),
        () => span.fail(CREATE_FAILURE)
      )
    } else {
      span.end()
    }
    return result
  } catch (error) {
    span.fail(CREATE_FAILURE)
    throw error
  }
}
