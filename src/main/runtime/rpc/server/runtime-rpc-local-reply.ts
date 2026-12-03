import { errorMessage } from '../../../../shared/errors/error-message'

export async function sendLocalRpcReply(
  message: string,
  result: Promise<unknown>,
  reply: (response: string) => void,
  buildError: (id: string, error: string) => unknown
): Promise<void> {
  try {
    reply(JSON.stringify(await result))
  } catch (error) {
    // Recover the request id best-effort so clients can correlate failure.
    let id = 'unknown'
    try {
      const parsed: unknown = JSON.parse(message)
      if (parsed && typeof parsed === 'object' && 'id' in parsed && typeof parsed.id === 'string') {
        id = parsed.id || id
      }
    } catch {}
    reply(JSON.stringify(buildError(id, errorMessage(error))))
  }
}
