/** The code a daemon sent, or the one its sentence stands for: daemons outlive updates, and older ones send no code. */
export function readSentErrorCode<Code extends string>(
  sentences: Readonly<Record<Code, string>>,
  message: string,
  sentCode: unknown
): Code | undefined {
  const isCode = (value: unknown): value is Code =>
    typeof value === 'string' && Object.hasOwn(sentences, value)
  return isCode(sentCode)
    ? sentCode
    : Object.keys(sentences)
        .filter(isCode)
        .find((code) => sentences[code] === message)
}
