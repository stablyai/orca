import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import { Transform, type StepMap } from '@tiptap/pm/transform'
import {
  canSkillTokenEndBefore,
  offsetsInCode,
  pastedSkillTokens,
  PILL_CHARACTER,
  skillTokenGapBefore,
  type PastedSkillToken
} from '#shared/native-chat/input/composer/native-chat-pasted-skill-tokens'
import type { NativeChatPickerSkill } from '#shared/native-chat/input/composer/native-chat-picker-items'
import { MAX_SKILL_REFS } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { SKILL_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import type { NativeChatPastedSkills } from '../pickers/use-native-chat-pasted-skills'
import { isNativeChatComposerEditorDisposed } from './native-chat-composer-editor-owner'
import {
  pastePromptContent,
  promptMentionContent,
  promptLeafText,
  promptTextOffset,
  promptTextPositions
} from './native-chat-prompt-document'

type PlacedPill = Parameters<NativeChatPastedSkills['placed']>[0][number]

/** A pasted token the chat has not listed yet, by its place in the document. */
type UnreadSkill = Pick<PastedSkillToken, 'token' | 'suffix'> & {
  from: number
  to: number
  /** Pasted right against text, which is not the user typing on. */
  againstText: boolean
}

function characterBefore(at: ResolvedPos): string {
  return at.nodeBefore ? (at.nodeBefore.text?.at(-1) ?? PILL_CHARACTER) : ''
}

function characterAfter(at: ResolvedPos): string {
  return at.nodeAfter ? (at.nodeAfter.text?.[0] ?? PILL_CHARACTER) : ''
}

/** The prompt's own text at its usual offsets, with nothing to read in its pills. */
function promptWords(doc: ProseMirrorNode, from = 0, to = doc.content.size): string {
  return doc.textBetween(from, to, '\n', (node) =>
    node.type.name === 'hardBreak' ? '\n' : PILL_CHARACTER.repeat(promptLeafText(node).length)
  )
}

/** Puts the pill in place of `from`..`to` and nothing beyond it, which undoing the paste relies on.
 *  Returns where it went; the ranges come in document order. */
function replaceWithPill(
  tr: Transform,
  { from, to, suffix }: Pick<UnreadSkill, 'from' | 'to' | 'suffix'>,
  skill: NativeChatPickerSkill,
  { lead, spaced }: { lead: string; spaced: boolean }
): number {
  const { schema } = tr.doc.type
  const start = tr.mapping.map(from, 1)
  tr.replaceWith(start, tr.mapping.map(to, -1), [
    ...(lead ? [schema.text(lead)] : []),
    schema.node(SKILL_NODE, { token: skill.token, path: skill.path ?? '', suffix }),
    ...(spaced ? [schema.text(' ')] : [])
  ])
  return start + lead.length
}

/**
 * Pastes `text` over the selection as one undo step, each skill it names as the pill a pick makes.
 * Names the chat has not listed yet go in as text and turn into pills once it has, wherever the
 * user left them alone; the returned function gives those up, and `onSettled` says none are left.
 */
export function pastePromptText(
  editor: Editor,
  text: string,
  mentionHost: string | null | undefined,
  skills?: NativeChatPastedSkills,
  onSettled?: () => void
): (() => void) | undefined {
  const { doc, selection } = editor.state
  // Mentions and chips first, so a skill is only ever read from the text left between them.
  const pasted = editor.schema.nodeFromJSON(promptMentionContent(text, mentionHost))
  const words = promptWords(pasted)
  const draft = promptWords(doc)
  const start = promptTextOffset(doc, selection.from)
  const previous = characterBefore(selection.$from)
  const next = characterAfter(selection.$to)
  const tokens = skills
    ? pastedSkillTokens(words, skills.prefix(), {
        before: draft.slice(0, start),
        after: draft.slice(promptTextOffset(doc, selection.to)),
        previous,
        next
      })
    : []
  // A paste naming more than one message can carry is a list of skills, not a call to them.
  if (!skills || tokens.length === 0 || tokens.length > MAX_SKILL_REFS) {
    pastePromptContent(editor.view, pasted)
    return undefined
  }

  const find = skills.read()
  const edges = promptTextPositions(
    pasted,
    tokens.flatMap(({ from, to }) => [from, to]),
    'before'
  )
  const tr = new Transform(pasted)
  const pills: PlacedPill[] = []
  const unread: UnreadSkill[] = []
  let stepsOverSpace = false
  tokens.forEach((token, index) => {
    const range = { ...token, from: edges[index * 2], to: edges[index * 2 + 1] }
    const last = token.to === words.length
    const skill = find(token.token, token.suffix, start + token.from === 0)
    if (skill) {
      const lead = token.from === 0 ? skillTokenGapBefore(previous, token.suffix) : ''
      // The caret goes after a space, as after a pick: typing goes on, and the menu stays closed.
      stepsOverSpace = last && next === ' '
      const trailing = last ? next : (words[token.to] ?? '')
      const at = replaceWithPill(tr, range, skill, {
        lead: lead ?? '',
        spaced: last ? !stepsOverSpace && !/^[.,;:!?]/.test(trailing) : false
      })
      pills.push({ token: skill.token, at: start + promptTextOffset(tr.doc, at) })
    } else if (skill === undefined) {
      unread.push({ ...range, againstText: last && /\S/u.test(next) })
    }
  })
  const offsets = unread
    .flatMap(({ from, to }) => [tr.mapping.map(from, 1), tr.mapping.map(to, -1)])
    .map((position) => start + promptTextOffset(tr.doc, position))
  pastePromptContent(editor.view, tr.doc, stepsOverSpace)
  skills.placed(pills)
  if (unread.length === 0) {
    return undefined
  }
  const positions = promptTextPositions(editor.state.doc, offsets, 'before')
  return pillOnceRead(
    editor,
    skills,
    unread.map((skill, index) => ({
      ...skill,
      from: positions[index * 2],
      to: positions[index * 2 + 1]
    })),
    onSettled
  )
}

/** Moves a pasted token along with one edit; null once the edit replaced or split any of it, which
 *  an undo does even when it puts the very same text back. */
function movedPast(map: StepMap, skill: UnreadSkill): UnreadSkill | null {
  let reached = false
  map.forEach((start, end) => {
    reached ||= start < skill.to && end > skill.from
  })
  if (reached) {
    return null
  }
  const to = map.map(skill.to, -1)
  return {
    ...skill,
    from: map.map(skill.from, 1),
    to,
    againstText: skill.againstText && map.map(skill.to, 1) === to
  }
}

function pillOnceRead(
  editor: Editor,
  skills: NativeChatPastedSkills,
  pasted: UnreadSkill[],
  onSettled?: () => void
): () => void {
  let unread = pasted
  const follow = ({
    transaction,
    appendedTransactions = []
  }: {
    transaction: Transaction
    appendedTransactions?: Transaction[]
  }): void => {
    // Already empty while the last pills go in, which stops the wait itself.
    if (unread.length === 0) {
      return
    }
    for (const { mapping } of [transaction, ...appendedTransactions]) {
      for (const map of mapping.maps.slice(mapping.from, mapping.to)) {
        unread = unread.flatMap((skill) => movedPast(map, skill) ?? [])
      }
    }
    if (unread.length === 0) {
      stop()
    }
  }
  editor.on('transaction', follow)
  const stop = (): void => {
    editor.off('transaction', follow)
    unread = []
    stopWaiting()
    onSettled?.()
  }
  const stopWaiting: () => void = skills.whenRead(() => {
    if (isNativeChatComposerEditorDisposed(editor)) {
      stop()
      return true
    }
    if (!editor.isEditable || editor.view.composing) {
      return false
    }
    const read = readPills(editor, skills, unread)
    // Before the change, which `follow` then moves them along with.
    unread = read.stillUnread
    if (read.pills.length > 0) {
      // Part of the paste, so undoing that takes the pills with it.
      editor.view.dispatch(read.tr.setMeta('addToHistory', false))
      skills.placed(read.pills)
    }
    if (unread.length > 0) {
      return false
    }
    stop()
    return true
  }, stop)
  return stop
}

/** The now listed skills turned into pills, and those still unread; edited ones are in neither. */
function readPills(
  editor: Editor,
  skills: NativeChatPastedSkills,
  pasted: readonly UnreadSkill[]
): { tr: Transaction; pills: PlacedPill[]; stillUnread: UnreadSkill[] } {
  const { doc, selection, tr } = editor.state
  const untouched = pasted.filter(({ from, to, token, suffix, againstText }) => {
    if (to <= from || to > doc.content.size || promptWords(doc, from, to) !== token + suffix) {
      return false
    }
    const next = characterAfter(doc.resolve(to))
    return (
      skillTokenGapBefore(characterBefore(doc.resolve(from)), suffix) !== null &&
      (againstText || canSkillTokenEndBefore(next, suffix))
    )
  })
  const offsets = untouched.map(({ from }) => promptTextOffset(doc, from))
  const inCode = offsetsInCode(promptWords(doc), offsets)
  const find = skills.read()
  const pills: PlacedPill[] = []
  const stillUnread: UnreadSkill[] = []
  let stepsOverSpace = false
  untouched.forEach((unread, index) => {
    const { from, to, token, suffix } = unread
    const skill = find(token, suffix, offsets[index] === 0)
    // Code is judged only once listed: until then a backtick may still be half of a pair.
    if (skill && !inCode[index]) {
      const next = characterAfter(doc.resolve(to))
      const atCaret = selection.empty && selection.head === to
      stepsOverSpace ||= atCaret && next === ' '
      const at = replaceWithPill(tr, unread, skill, {
        lead: skillTokenGapBefore(characterBefore(doc.resolve(from)), suffix) ?? '',
        spaced: (/\S/u.test(next) && !/^[.,;:!?]/.test(next)) || (atCaret && next !== ' ')
      })
      pills.push({ token: skill.token, at: promptTextOffset(tr.doc, at) })
    } else if (skill === undefined) {
      stillUnread.push(unread)
    }
  })
  if (stepsOverSpace) {
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(selection.head) + 1))
  }
  return { tr, pills, stillUnread }
}
