export type GeminiAppReplyParse =
  | { kind: 'reply'; text: string }
  | { kind: 'generic-failure'; text: string }

export class GeminiAppReplyFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GeminiAppReplyFormatError'
  }
}

function isGenericFailure(text: string): boolean {
  return /^(?:something went wrong(?: with gemini)?|there was a problem with gemini|gemini is unavailable)(?:[.!]|$)/i.test(
    text.trim()
  )
}

export function parseGeminiAppReply(
  segments: readonly string[],
  tag: string
): GeminiAppReplyParse {
  const text = segments.join('')
  const begin = `ORCA-BEGIN-${tag}`
  const end = `ORCA-END-${tag}`
  const beginAt = text.indexOf(begin)
  const endAt = text.indexOf(end)

  if (beginAt < 0 || endAt < 0) {
    if (isGenericFailure(text)) {
      return { kind: 'generic-failure', text: text.trim() }
    }
    throw new GeminiAppReplyFormatError(
      'Gemini App returned an unframed reply. The response was not accepted.'
    )
  }

  if (
    beginAt !== text.lastIndexOf(begin) ||
    endAt !== text.lastIndexOf(end) ||
    endAt <= beginAt + begin.length ||
    text.slice(0, beginAt).trim() !== '' ||
    text.slice(endAt + end.length).trim() !== ''
  ) {
    throw new GeminiAppReplyFormatError(
      'Gemini App returned ambiguous reply delimiters. The response was not accepted.'
    )
  }

  let bodyStart = beginAt + begin.length
  if (text.startsWith('\r\n', bodyStart)) bodyStart += 2
  else if (text.startsWith('\n', bodyStart)) bodyStart++
  else {
    throw new GeminiAppReplyFormatError(
      'Gemini App did not place the reply after its start delimiter.'
    )
  }

  let body = text.slice(bodyStart, endAt)
  if (body.endsWith('\r\n')) body = body.slice(0, -2)
  else if (body.endsWith('\n')) body = body.slice(0, -1)

  if (body.trim().length === 0 || Buffer.byteLength(body, 'utf8') > 64 * 1024) {
    throw new GeminiAppReplyFormatError(
      'Gemini App reply was empty or exceeded the supported size.'
    )
  }
  return { kind: 'reply', text: body }
}
