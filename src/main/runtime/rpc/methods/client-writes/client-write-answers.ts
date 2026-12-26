// Longer than a phone waits to reconnect before it stops asking.
const ANSWER_TTL_MS = 20 * 60_000
const MAX_ANSWERS = 256
const BOARD_COMMENT = 'github.project.addIssueCommentBySlug'
const MAX_BOARD_COMMENT_ANSWERS = 64

type Caller = { runtime: object; pairedDeviceId?: string }
type Answer = { result: Promise<unknown>; settledAt: number | null }

const answersByRuntime = new WeakMap<object, Map<string, Answer>>()

// Board replies contain the full comment and must not evict issue or commit confirmations.
const boardAnswersByRuntime = new WeakMap<object, Map<string, Answer>>()

function answersOf(method: string, caller: Caller): Map<string, Answer> {
  const cache = method === BOARD_COMMENT ? boardAnswersByRuntime : answersByRuntime
  let answers = cache.get(caller.runtime)
  if (!answers) {
    answers = new Map()
    cache.set(caller.runtime, answers)
  }
  const oldest = performance.now() - ANSWER_TTL_MS
  for (const [key, { settledAt }] of answers) {
    if (settledAt !== null && (settledAt < oldest || answers.size > MAX_ANSWERS)) {
      answers.delete(key)
    }
  }
  return answers
}

function answerKey(method: string, id: string, caller: Caller): string {
  return JSON.stringify([caller.pairedDeviceId ?? null, method, id])
}

/** Runs a client's write and keeps its result, so a client that lost the reply can ask instead of writing again. */
export function rememberClientWrite<T>(
  method: string,
  id: string | undefined,
  caller: Caller,
  write: () => Promise<T>
): Promise<T> {
  const result = write()
  if (id !== undefined) {
    const answer: Answer = { result, settledAt: null }
    const answers = answersOf(method, caller)
    answers.set(answerKey(method, id, caller), answer)
    if (method === BOARD_COMMENT && answers.size > MAX_BOARD_COMMENT_ANSWERS) {
      const oldest = answers.keys().next()
      if (!oldest.done) {
        answers.delete(oldest.value)
      }
    }
    const settle = () => {
      answer.settledAt = performance.now()
    }
    result.then(settle, settle)
  }
  return result
}

/** The result of an earlier write, waiting for one that still runs; undefined when this host has none. */
export function readClientWriteAnswer(
  method: string,
  id: string,
  caller: Caller
): Promise<unknown> | undefined {
  return answersOf(method, caller).get(answerKey(method, id, caller))?.result
}
