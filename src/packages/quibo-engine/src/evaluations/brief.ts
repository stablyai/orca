import type { ChangedFile, EvaluationBrief, MergedChange, Message, Ticket } from '../contracts'

const MAX_BODY_CHARS = 30_000
const MAX_COMMENT_CHARS = 30_000

/** Small diffs first, so one huge generated file does not hide all the others. */
function cutDiff(files: readonly ChangedFile[], maxChars: number): { diff: string; cut: boolean } {
  const shown = new Map<ChangedFile, string>()
  let left = maxChars
  const bySize = files
    .filter((file) => file.patch !== null)
    .sort((a, b) => (a.patch?.length ?? 0) - (b.patch?.length ?? 0))
  for (const file of bySize) {
    const patch = file.patch ?? ''
    if (left <= 0) {
      break
    }
    shown.set(file, patch.length <= left ? patch : `${patch.slice(0, left)}\n[cut here]`)
    left -= patch.length
  }
  const diff = files
    .filter((file) => shown.has(file))
    .map((file) => `--- ${file.path}\n${shown.get(file)}`)
    .join('\n\n')
  // GitHub sends no diff for a binary file, which has no changed lines, nor for a very large one.
  const unsent = files.some((file) => file.patch === null && file.additions + file.deletions > 0)
  return { diff, cut: left < 0 || shown.size < bySize.length || unsent }
}

/** The newest comments that fit, oldest first. */
function cutComments(comments: readonly Message[]): { bodies: string[]; cut: boolean } {
  const bodies: string[] = []
  let left = MAX_COMMENT_CHARS
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const { body } = comments[index]
    left -= body.length
    if (left < 0) {
      return { bodies, cut: true }
    }
    bodies.unshift(body)
  }
  return { bodies, cut: false }
}

export function evaluationBrief(
  ticket: Ticket,
  comments: readonly Message[],
  number: number,
  change: MergedChange,
  maxDiffChars: number
): EvaluationBrief {
  const { diff, cut } = cutDiff(change.files, maxDiffChars)
  const said = cutComments(comments)
  return {
    ticket: { title: ticket.title, body: ticket.body.slice(0, MAX_BODY_CHARS) },
    comments: said.bodies,
    pullRequest: {
      number,
      files: change.files.map(
        ({ path, status, additions, deletions }) =>
          `${path} (${status}, +${additions} -${deletions})`
      ),
      diff
    },
    partial: cut || said.cut || !change.complete || ticket.body.length > MAX_BODY_CHARS
  }
}
