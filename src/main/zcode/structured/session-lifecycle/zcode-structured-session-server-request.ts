// What one chat's session answers to the zcode app-server's own requests, from its launch until it closes.
import type { ZcodeStructuredSession } from './zcode-structured-session'
import { zcodeReadOnlyAnswer } from '../prompts/zcode-structured-read-only'

/** Routes one server→client request and answers bookkeeping asks directly. */
export function answerZcodeServerRequest(
  session: ZcodeStructuredSession,
  method: string,
  params: unknown,
  id: number | string
): void {
  const { connection, deps, prompts } = session
  if (method === 'session/requestRuntimePreferences') {
    connection.respond(id, {
      nativeSearchEnhancementsEnabled: false,
      memoryEnabled: false,
      askUserQuestionAutoResolutionEnabled: false
    })
    return
  }
  if (method === 'session/readReplyLanguage') {
    connection.respond(id, {})
    return
  }
  if (method === 'interaction/requestProviderRuntimeHeaders') {
    // The selected ZCode runtime owns authentication. Never forward unrelated account credentials.
    connection.respondWithError(id, -32000, 'Configure a model in the selected ZCode runtime.')
    return
  }
  if (method === 'interaction/requestOfficialMcpAuthHeaders') {
    connection.respondWithError(id, -32000, 'official MCP auth is unavailable in Orca chats')
    return
  }
  // A read-only session asks nobody: nobody watches it to answer, and it may do nothing that needs asking.
  const refusal = deps.launch.readOnly ? zcodeReadOnlyAnswer(method, deps.launch.readOnly) : null
  if (refusal) {
    connection.respond(id, refusal)
    return
  }
  if (method === 'interaction/requestPermission' || method === 'interaction/requestUserInput') {
    // handle can throw synchronously (unsupported shape); deferring keeps that throw inside
    // the promise so the provider still receives the error reply.
    void Promise.resolve()
      .then(() => prompts.handle(method, params, id))
      .catch((error: unknown) => {
        deps.logger?.warn('zcode interaction could not be answered', {
          scope: 'zcode-interaction',
          method,
          error
        })
        connection.respondWithError(id, -32603, String(error))
      })
    return
  }
  deps.logger?.warn('zcode app-server sent an unknown request', {
    scope: 'zcode-request-unknown',
    method
  })
  connection.respondWithError(id, -32601, `Orca does not answer ${method}`)
}
