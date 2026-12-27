import { createInterface } from 'node:readline'
import type { GoogleSignInStatus } from '#shared/google/google-connect-types'
import { errorMessage } from '#shared/errors/error-message'
import type { HandlerContext } from '../dispatch/dispatch'

export function relayGoogleSignInPastes(
  ctx: HandlerContext,
  flowId: string,
  input: NodeJS.ReadableStream
): () => void {
  if (!input.readable) {
    return () => {}
  }
  const lines = createInterface({ input, terminal: false })
  let sent = false
  lines.on('line', (line) => {
    const callbackUrl = line.trim()
    if (sent || !callbackUrl) {
      return
    }
    void ctx.client
      .call<GoogleSignInStatus>('google.finishSignIn', { flowId, address: callbackUrl })
      .then(() => {
        sent = true
        process.stderr.write('Got it. Finishing…\n')
      })
      .catch((error: unknown) => {
        process.stderr.write(`${errorMessage(error)}\n`)
      })
  })
  return () => lines.close()
}
