import { codexForkModelOverrides } from './codex-fork-model-overrides'

/** Inputs for one `thread/fork` request; `ephemeral` is only sent when a caller sets it. */
export type CodexForkRequestInput = {
  threadId: string
  lastTurnId?: string
  beforeTurnId?: string
  cwd: string
  selectedModel?: string
  sourceThread?: Record<string, unknown> | null
  ephemeral?: boolean
}

/** Builds the `thread/fork` params so copies keep the server default while live forks can opt in. */
export function codexForkRequest(input: CodexForkRequestInput): Record<string, unknown> {
  return {
    threadId: input.threadId,
    ...(input.lastTurnId
      ? { lastTurnId: input.lastTurnId }
      : input.beforeTurnId
        ? { beforeTurnId: input.beforeTurnId }
        : {}),
    excludeTurns: true,
    cwd: input.cwd,
    // A copy is a user thread too, so its Full Access turns show a server's form.
    threadSource: 'user',
    ...codexForkModelOverrides(input.selectedModel, input.sourceThread),
    ...(typeof input.ephemeral === 'boolean' ? { ephemeral: input.ephemeral } : {})
  }
}
