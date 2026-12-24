// Salvage: owner decisions the status move took out of MEMORY.md, offered back word for word. No
// model reads or writes them: fixed patterns pick the candidates, a later journal line on the same
// work only adds a note to one, and the owner's answer is read by its exact forms alone.
import { createHash } from 'node:crypto'

/** A moved line's identity: its journal month and its words as moved. A line reworded since is a
 *  new line, never this one. */
export function salvageLineHash(month: string, line: string): string {
  return createHash('sha256').update(`${month}\n${line.trimEnd()}`).digest('hex')
}

/** What the owner deciding sounds like. A line that matches stays in MEMORY.md, so a false match
 *  only costs its bytes, while a miss moves a decision out to the journal, where the bot's rule
 *  is to search before saying nothing is recorded. Most hits name the owner, so they need the
 *  owner's names to be found. */
const VERBS = [
  'pick(?:s|ed)?',
  'decid(?:e|es|ed)',
  'chose|chos(?:e|en)|choos(?:e|es)',
  'prefer(?:s|red)?',
  'approv(?:e|es|ed)',
  "okayed|ok'd",
  'reject(?:s|ed)?',
  'declin(?:e|es|ed)',
  'agree(?:s|d)?',
  'confirm(?:s|ed)?',
  // Not bare "rule": "no owner rule yet" only mentions one.
  'rul(?:es|ed)',
  'want(?:s|ed)?',
  'said|says',
  'told|tells?',
  'ask(?:s|ed)?',
  'sign(?:s|ed)? off',
  'go(?:es)? with|went with'
]
/** Not inside a word: a name or verb counts only as a whole word ("co-owner" is not "owner"). */
const EDGE = '\\p{L}\\p{N}_-'
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const word = (pattern: string): string => `(?<![${EDGE}])(?:${pattern})(?![${EDGE}])`

/**
 * Whether a line reads as the owner deciding, so the status move leaves it in MEMORY.md:
 * - the owner named ("owner" or one of `ownerNames`), then a decision verb in the same clause
 *   within 20 characters ("Dana picked", "owner decided to");
 * - a decision verb, then "by" or "from" the owner ("approved by Dana", "go-ahead from owner"),
 *   or "per" the owner;
 * - the owner's words after a colon ("Dana: CSV first", "owner: 'CSV first'"), "Dana's call" or
 *   "owner's decision", or an owner rule stated ("owner rule: ...").
 * "decided" with no owner named is anyone's, so never enough; "code owner" is a role.
 */
export function salvageCandidateTest(ownerNames: readonly string[]): (text: string) => boolean {
  // Either apostrophe in a name matches both ("O'Brien", "O\u2019Brien").
  const named = ownerNames
    .map((name) => escaped(name.trim()).replace(/['\u2019]/g, "['\u2019]"))
    .filter(Boolean)
  const who = `(?<!code )${word(['owner', ...named].join('|'))}`
  const verb = word(VERBS.join('|'))
  // The words between stay in one clause: no stop, semicolon, comma, colon or "|", so "asked Dana,
  // reviewer picked" is the reviewer's.
  const gap = '[^.;,:|\\n]{0,20}?'
  const tests = [
    new RegExp(`${who}${gap}${verb}`, 'iu'),
    new RegExp(
      `(?:${verb}|${word('go-ahead|ok|sign-off')})\\s+(?:by|from)\\s+(?:the\\s+)?${who}`,
      'iu'
    ),
    new RegExp(`${word('per')}\\s+(?:the\\s+)?${who}`, 'iu'),
    // The owner's own words after a colon: quoted ("owner: 'CSV first'"), or unquoted after a
    // name ("Dana: CSV first"). An unquoted "owner:" labels whose work it is ("owner: ctx_ab12").
    new RegExp(`${who}\\s*:\\s*["'\\u2018\\u201c]`, 'iu'),
    ...(named.length > 0 ? [new RegExp(`${word(named.join('|'))}\\s*:\\s*\\S`, 'iu')] : []),
    // "Dana's call", "owner's decision".
    new RegExp(`${who}['\\u2019]s\\s+(?:call|decision|pick|choice|rule|preference)`, 'iu'),
    // A rule stated, not one merely mentioned ("no owner rule yet").
    /\bowner rule\s*:/i
  ]
  return (text) => tests.some((test) => test.test(text))
}
