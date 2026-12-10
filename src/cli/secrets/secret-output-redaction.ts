import { StringDecoder } from 'node:string_decoder'

export type SecretOutputRedactor = { write: (chunk: Buffer) => string; end: () => string }

/** True when `value` could appear across or inside `mask` once the mask is placed in output. */
function maskOverlapsValue(mask: string, value: string): boolean {
  if (mask.includes(value) || value.includes(mask)) {
    return true
  }
  for (let length = 1; length < Math.min(mask.length, value.length); length += 1) {
    if (mask.endsWith(value.slice(0, length)) || mask.startsWith(value.slice(-length))) {
      return true
    }
  }
  return false
}

function secretOutputMask(name: string, value: string): string {
  const labeled = `[redacted:${name}]`
  if (!maskOverlapsValue(labeled, value)) {
    return labeled
  }
  // A mask of a character the value lacks can never join the text around it to rebuild the value.
  let code = '*'.charCodeAt(0)
  while (value.includes(String.fromCharCode(code))) {
    code += 1
  }
  return String.fromCharCode(code).repeat(3)
}

export function createSecretOutputRedactor(name: string, value: string): SecretOutputRedactor {
  const decoder = new StringDecoder('utf8')
  const mask = secretOutputMask(name, value)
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
