import type { BotToolProblem, BotToolServer } from '../../../shared/bot-tools'
import {
  knownSecretValues,
  secretEchoForms
} from '../../../shared/observability/known-secret-values'
import { replaceRedactionSpans, spansOfCopies } from '../../../shared/observability/redaction-spans'

/** The servers' saved values, each once, in every form a tool may print them in. */
function botToolSecrets(servers: readonly BotToolServer[]): string[] {
  const values = servers.flatMap((server) =>
    Object.values(('url' in server ? server.headers : server.env) ?? {})
  )
  // API keys Orca put into a bot's environment are scrubbed from its tool output the same way.
  return [...new Set([...values.filter(Boolean).flatMap(secretEchoForms), ...knownSecretValues()])]
}

// Every copy is found in the text as it is before any is replaced, so two copies that overlap leave
// no part of either.
const redacted = (text: string, secrets: readonly string[]): string =>
  replaceRedactionSpans(text, spansOfCopies(text, secrets), '[redacted]')

export function redactBotToolText(text: string, servers: readonly BotToolServer[]): string {
  return redacted(text, botToolSecrets(servers))
}

export function redactBotToolProblems(
  problems: Map<string, BotToolProblem>,
  servers: readonly BotToolServer[]
): Record<string, BotToolProblem> {
  let secrets: string[] | undefined
  return Object.fromEntries(
    [...problems].map(([name, problem]) => [
      name,
      problem.detail
        ? { ...problem, detail: redacted(problem.detail, (secrets ??= botToolSecrets(servers))) }
        : problem
    ])
  )
}
