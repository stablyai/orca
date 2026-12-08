import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { withCodexSkillRootsThreadConfig } from '../launch/codex-structured-skill-roots'
import { withCodexReadOnlyMcpOff } from '../prompts/codex-structured-read-only'
import type { acquireCodexStructuredSession } from './codex-structured-session-acquire'
import type {
  CodexAcquisitionAttempt,
  CodexStructuredLaunch,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

export function codexAcquisitionMemoryLaunch(
  context: Parameters<typeof acquireCodexStructuredSession>[0],
  attempt: CodexAcquisitionAttempt,
  generation: string,
  resolved: CodexStructuredLaunch
): CodexStructuredLaunch {
  const { model: _savedNextModel, ...settings } = resolved
  const options = context.input.options
  const launch =
    options === undefined
      ? resolved
      : { ...settings, ...(options.model ? { model: options.model } : {}) }
  const sessionId = context.input.identity.sessionId
  return (
    context.deps.memoryFlushes?.launch({
      sessionId,
      fence: context.input.fence,
      launch,
      session: () => context.sessions.get(sessionId),
      current: () => {
        const session = context.sessions.get(sessionId)
        return session
          ? !session.ended && session.acquisitionGeneration === generation
          : context.acquisitions.get(sessionId) === attempt && !attempt.cancelled
      }
    }) ?? launch
  )
}

export async function prepareCodexThreadLaunch(
  sessionId: string,
  connection: CodexAppServerConnection,
  source: CodexStructuredLaunch,
  deps: CodexStructuredSessionAdapterDeps
): Promise<CodexStructuredLaunch> {
  const launch = (await deps.memoryFlushes?.threadLaunch(sessionId, connection, source)) ?? source
  const opening = await withCodexReadOnlyMcpOff(connection, launch, deps.requestTimeoutMs)
  return withCodexSkillRootsThreadConfig(connection, opening, {
    sessionId,
    ...(deps.logger ? { logger: deps.logger } : {})
  })
}
