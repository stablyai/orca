import { StringDecoder } from 'node:string_decoder'

export type SecretOutputRedactor = { write: (chunk: Buffer) => string; end: () => string }

export function createSecretOutputRedactor(name: string, value: string): SecretOutputRedactor {
  const decoder = new StringDecoder('utf8')
  const mask = `[redacted:${name}]`
  // A tail this long may hold the start of the value; it waits for the next chunk.
  const hold = Math.max(0, value.length - 1)
  let pending = ''
  const flush = (text: string, final: boolean): string => {
    const replaced = text.split(value).join(mask)
    if (final || hold === 0) {
      pending = ''
      return replaced
    }
    // Hold back only a tail that could still begin the value.
    let keep = Math.min(hold, replaced.length)
    while (keep > 0 && !value.startsWith(replaced.slice(replaced.length - keep))) {
      keep -= 1
    }
    pending = replaced.slice(replaced.length - keep)
    return replaced.slice(0, replaced.length - keep)
  }
  return {
    write: (chunk) => flush(pending + decoder.write(chunk), false),
    end: () => flush(pending + decoder.end(), true)
  }
}
