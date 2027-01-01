/** Claude sends ANTHROPIC_CUSTOM_HEADERS' Authorization or X-Api-Key line without a login. */
export function claudeCustomHeadersCarryCredential(headers: unknown): boolean {
  return (
    typeof headers === 'string' &&
    /^[ \t]*(?:authorization|x-api-key)[ \t]*:[ \t]*\S/im.test(headers)
  )
}
