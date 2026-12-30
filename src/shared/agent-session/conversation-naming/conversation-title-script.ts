const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/** A provider title may refine a first-message name, but must not turn a CJK prompt into an English-only title. */
export function providerTitleKeepsScript(
  firstMessageName: string | undefined,
  providerTitle: string
): boolean {
  return (
    firstMessageName === undefined ||
    !CJK_SCRIPT.test(firstMessageName) ||
    CJK_SCRIPT.test(providerTitle)
  )
}
