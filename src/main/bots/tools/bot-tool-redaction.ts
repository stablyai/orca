import { botToolDetail, type BotToolProblem, type BotToolServer } from '#shared/bot-tools'
import { isCredentialName } from '#shared/observability/credential-assignment-redaction'
import { redactString } from '#shared/observability/redactor'

const URL_USERINFO = /(:\/\/)[^/@\s]+@/g

function redactedArg(arg: string, flag = ''): string {
  if (flag === '--header' || flag === '-H') {
    return arg.replace(/:[\s\S]*/, ': [redacted]')
  }
  if (flag.startsWith('-') && isCredentialName(flag) && !arg.startsWith('-')) {
    return '[redacted]'
  }
  return redactString(arg).replace(URL_USERINFO, '$1[redacted]@')
}

/** `botToolDetail` for lists and chat cards, without the credentials a command takes as arguments. */
export const redactedBotToolDetail = (server: BotToolServer): string =>
  botToolDetail(
    'url' in server
      ? server
      : {
          ...server,
          args: server.args.map((arg, index) => redactedArg(arg, server.args[index - 1]))
        }
  )

/** The servers' saved values, each once, longest first so a value inside another leaves no part. */
function botToolSecrets(servers: readonly BotToolServer[]): string[] {
  const values = servers.flatMap((server) =>
    Object.values(('url' in server ? server.headers : server.env) ?? {})
  )
  return [...new Set(values.filter(Boolean))].sort((a, b) => b.length - a.length)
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
