// Longer than a phone waits to reconnect before it stops asking.
const ANSWER_TTL_MS = 20 * 60_000
const MAX_ANSWERS = 256

type Caller = { runtime: object; pairedDeviceId?: string }
type Answer = { result: Promise<unknown>; settledAt: number | null }

/** Refusals told to a client that asked, so the dispatcher can mark them as the write's own. */
export const toldClientWriteRefusals = new WeakSet<Error>()

type AnswersByRuntime = WeakMap<object, Map<string, Answer>>
const shared: AnswersByRuntime = new WeakMap()
// Bursts of terminal and automation activity must not displace one another or a lost commit receipt.
const dedicated = new Map<string, AnswersByRuntime>([
  ['terminal.send', new WeakMap()],
  ['automation.runNow', new WeakMap()]
])

function answersOf(
  caller: Caller,
  answersByRuntime = shared,
  limit = MAX_ANSWERS
): Map<string, Answer> {
  let answers = answersByRuntime.get(caller.runtime)
  if (!answers) {
    answers = new Map()
    answersByRuntime.set(caller.runtime, answers)
  }
  const oldest = performance.now() - ANSWER_TTL_MS
  for (const [key, { settledAt }] of answers) {
    if (settledAt !== null && (settledAt < oldest || answers.size > limit)) {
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
  if (id === undefined) {
    return write()
  }
  const pool = dedicated.get(method)
  const answers = answersOf(caller, pool, pool ? MAX_ANSWERS - 1 : MAX_ANSWERS)
  // Only unresolved writes remain. Refuse before executing instead of forgetting an in-flight result.
  if (pool && answers.size >= MAX_ANSWERS) {
    return Promise.reject(new Error('Too many pending requests. Try again shortly.'))
  }
  const result = write()
  const answer: Answer = { result, settledAt: null }
  answers.set(answerKey(method, id, caller), answer)
  const settle = () => {
    answer.settledAt = performance.now()
  }
  result.then(settle, settle)
  return result
}

/** The result of an earlier write, waiting for one that still runs; undefined when this host has none. */
export function readClientWriteAnswer(
  method: string,
  id: string,
  caller: Caller
): Promise<unknown> | undefined {
  return answersOf(caller, dedicated.get(method)).get(answerKey(method, id, caller))?.result
}
