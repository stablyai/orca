const CJK_CHARACTERS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
/** Skips identifiers, acronyms and filenames, which CJK prompts often contain. */
const ORDINARY_LATIN_WORDS = /(?<![\p{L}\p{N}._/-])[A-Za-z]?[a-z]+(?![\p{L}\p{N}_/-]|\.\p{L})/gu

const countMatches = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

/** A provider title may refine a first-message name, but must not turn a mainly CJK one into an English-only title. */
export function providerTitleKeepsScript(
  firstMessageName: string | undefined,
  providerTitle: string
): boolean {
  const cjkCount = countMatches(firstMessageName ?? '', CJK_CHARACTERS)
  return (
    cjkCount === 0 ||
    cjkCount < 2 * countMatches(firstMessageName ?? '', ORDINARY_LATIN_WORDS) ||
    countMatches(providerTitle, CJK_CHARACTERS) > 0
  )
}
