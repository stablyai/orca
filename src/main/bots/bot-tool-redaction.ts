import type { BotToolProblem, BotToolServer } from '../../shared/bot-tools'
import { knownSecretValues } from '../../shared/observability/known-secret-values'

/** The servers' saved values, each once, longest first so a value inside another leaves no part. */
function botToolSecrets(servers: readonly BotToolServer[]): string[] {
  const values = servers.flatMap((server) =>
    Object.values(('url' in server ? server.headers : server.env) ?? {})
  )
  // API keys Orca put into a bot's environment are scrubbed from its tool output the same way.
  return [...new Set([...values.filter(Boolean), ...knownSecretValues()])].sort(
    (a, b) => b.length - a.length
  )
}

const redacted = (text: string, secrets: readonly string[]): string =>
  secrets.reduce((value, secret) => value.split(secret).join('[redacted]'), text)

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
