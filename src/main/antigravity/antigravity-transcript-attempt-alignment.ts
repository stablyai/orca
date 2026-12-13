import {
  antigravityAssistantsMatch,
  antigravityUserPromptsMatch,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

const MAX_ALIGNMENT_STATES = 32_768

type KeptTurn = { index: number; previous: KeptTurn | null }
type Alignment = {
  path: KeptTurn | null
  importedDrift: { index: number; transcriptIndex: number } | null
  transcriptIndex: number
}

/** Missing steers must be considered together; a locally worse omission can preserve a later reply. */
export function alignAntigravityJournalAttempts(
  turns: readonly AntigravityJournalTurn[],
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): readonly AntigravityJournalTurn[] | null {
  if (!turns.some((turn) => turn.unansweredSteer || turn.unansweredFailedAttempt)) {
    return turns
  }
  const pending: (Map<string, Alignment> | undefined)[] = []
  const retryAfter: number[] = []
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index]!
    retryAfter[index] =
      turn.unansweredSteer || turn.unansweredFailedAttempt
        ? (retryAfter[index + 1] ?? turns.length)
        : index
  }
  let stateCount = 0
  const add = (index: number, state: Alignment): boolean => {
    const states = (pending[index] ??= new Map())
    const key = `${state.transcriptIndex}:${state.importedDrift?.index ?? -1}:${state.importedDrift?.transcriptIndex ?? -1}`
    if (!states.has(key)) {
      if (++stateCount > MAX_ALIGNMENT_STATES) {
        return false
      }
      states.set(key, state)
    }
    return true
  }
  add(0, { path: null, importedDrift: null, transcriptIndex: 0 })
  let best: { path: KeptTurn | null; index: number; transcriptIndex: number; rewound: number } = {
    path: null,
    index: 0,
    transcriptIndex: 0,
    rewound: turns.length
  }
  for (let index = 0; index <= turns.length; index++) {
    const states = pending[index]
    if (!states) {
      continue
    }
    pending[index] = undefined
    for (const state of states.values()) {
      const { transcriptIndex } = state
      const turn = turns[index]
      const transcriptTurn = transcriptTurns[transcriptIndex]
      const keep = (keptIndex: number): boolean => {
        const kept = turns[keptIndex]!
        return add(keptIndex + 1, {
          transcriptIndex: transcriptIndex + 1,
          path: { index: keptIndex, previous: state.path },
          importedDrift: kept.importedOnly
            ? (state.importedDrift ??
              (antigravityAssistantsMatch(kept, transcriptTurn!)
                ? null
                : { index: keptIndex, transcriptIndex }))
            : null
        })
      }
      if (turn && transcriptTurn && antigravityUserPromptsMatch(turn, transcriptTurn)) {
        if (!keep(index)) {
          return null
        }
      } else {
        const rewound =
          turns.length -
          index +
          transcriptIndex -
          (state.importedDrift?.transcriptIndex ?? transcriptIndex)
        if (
          rewound < best.rewound ||
          (rewound === best.rewound && transcriptIndex > best.transcriptIndex)
        ) {
          best = { path: state.path, index, transcriptIndex, rewound }
        }
      }
      if (turn?.unansweredSteer && !add(index + 1, state)) {
        return null
      }
      if (turn?.unansweredFailedAttempt && transcriptTurn) {
        const retryIndex = retryAfter[index]!
        const retry = turns[retryIndex]
        // Skip failures and intervening missing steers only with the following native reply's proof.
        if (
          retry &&
          !retry.importedOnly &&
          retry.hasAssistText &&
          antigravityUserPromptsMatch(retry, transcriptTurn) &&
          antigravityAssistantsMatch(retry, transcriptTurn) &&
          !keep(retryIndex)
        ) {
          return null
        }
      }
    }
  }
  const prefix: AntigravityJournalTurn[] = []
  for (let node = best.path; node; node = node.previous) {
    prefix.push(turns[node.index]!)
  }
  prefix.reverse()
  return [...prefix, ...turns.slice(best.index)]
}
