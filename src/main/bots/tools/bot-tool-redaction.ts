import { botToolDetail, type BotToolProblem, type BotToolServer } from '#shared/bot-tools'
import { isCredentialName } from '#shared/observability/credential-assignment-redaction'
import { redactString } from '#shared/observability/redactor'

// Hides up to the last @ for every scheme, unless the shared redactor already found the login.
const URL_USERINFO = /(:\/\/)(?!\[redacted\]@)[^/\s]+@/g

/** A dotted host followed only by `key=value` pairs, so an @ in it is not a login's. */
const PLAIN_QUERY_URL =
  /^https?:\/\/[a-z\d-]+(?:\.[a-z\d-]+)+\?[^\s:=&@]+=[^\s:&]*(?:&[^\s:=&@]+=[^\s:&]*)*$/i

const redactText = (value: string): string =>
  redactString(value).replace(URL_USERINFO, '$1[redacted]@')

const redactServerUrl = (url: string): string =>
  PLAIN_QUERY_URL.test(url) ? redactString(url) : redactText(url)

/** The flag an argument carries with its value: `--flag=value`, or `-HName: value`. */
const INLINE_FLAG = /^(?:-H(?=[^=:\s]+:)|-[^=:\s]+=)/

function redactedArg(arg: string, previous = ''): string {
  const inline = INLINE_FLAG.exec(arg)?.[0] ?? ''
  const flag = inline ? inline.replace('=', '') : arg.startsWith('-') ? '' : previous
  const value = arg.slice(inline.length)
  if ((flag === '--header' || flag === '-H') && value.includes(':')) {
    return `${inline}${value.replace(/:[\s\S]*/, ': [redacted]')}`
  }
  if (/^-[^=]+$/.test(flag) && isCredentialName(flag)) {
    return `${inline}[redacted]`
  }
  return redactText(arg)
}

/** `botToolDetail` for lists and chat cards, without credentials in URLs or command arguments. */
export const redactedBotToolDetail = (server: BotToolServer): string =>
  botToolDetail(
    'url' in server
      ? { ...server, url: redactServerUrl(server.url) }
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
