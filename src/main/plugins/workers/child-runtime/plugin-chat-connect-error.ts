import { errorMessage } from '#shared/errors/error-message'
import { connectionFailure } from '../../../network/connection-failure'

const NO_ANSWER = 'the server did not answer'
const NOT_SECURE = 'this address does not answer over https'
const WORDS = new Map([
  ['EPROTO', NOT_SECURE],
  ['ERR_SSL_PACKET_LENGTH_TOO_LONG', NOT_SECURE],
  ['ERR_SSL_WRONG_VERSION_NUMBER', NOT_SECURE],
  ['ENOTFOUND', 'there is no server at this address'],
  ['ECONNREFUSED', 'nothing answers at this address'],
  ['ECONNRESET', NO_ANSWER],
  ['EHOSTUNREACH', NO_ANSWER],
  ['UND_ERR_SOCKET', NO_ANSWER],
  ['UND_ERR_HEADERS_TIMEOUT', NO_ANSWER],
  ['EAI_AGAIN', 'this computer is not connected to the network'],
  ['ENETUNREACH', 'this computer is not connected to the network']
])

const codeOf = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error ? String(error.code) : undefined

/** What the owner reads when `connect` fails. Words the plugin wrote itself stay. */
export function chatConnectErrorText(error: unknown): string {
  const text = errorMessage(error)
  // Only `fetch` hides the reason in its cause; an error with a cause of its own was worded.
  const raw = error instanceof TypeError && text === 'fetch failed' ? error.cause : error
  const code = codeOf(raw)
  if (!code) {
    return text
  }
  const failure = connectionFailure(raw)
  const words =
    failure?.reason === 'tls_untrusted'
      ? 'the certificate of the server cannot be trusted'
      : failure?.reason === 'connect_timeout'
        ? NO_ANSWER
        : WORDS.get(code)
  return words ? `${words} (${code}).` : text
}
