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
type Pool = { writes: AnswersByRuntime; refusals: AnswersByRuntime; limit: number }
const dedicated = new Map<string, Pool>([
  ['terminal.send', { writes: new WeakMap(), refusals: new WeakMap(), limit: MAX_ANSWERS }],
  ['automation.runNow', { writes: new WeakMap(), refusals: new WeakMap(), limit: MAX_ANSWERS }],
  ['automation.rerun', { writes: new WeakMap(), refusals: new WeakMap(), limit: MAX_ANSWERS }],
  // Its answers hold the whole comment, so it keeps fewer.
  [
    'github.project.addIssueCommentBySlug',
    { writes: new WeakMap(), refusals: new WeakMap(), limit: 64 }
  ]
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
  const key = answerKey(method, id, caller)
  const answers = answersOf(caller, pool?.writes, pool ? pool.limit - 1 : MAX_ANSWERS)
  pool?.refusals.get(caller.runtime)?.delete(key)
  // Only unresolved writes remain. Refuse before executing instead of forgetting an in-flight result.
  if (pool && answers.size >= pool.limit) {
    // A phone can lose this refusal too. Keep it separately so no pending answer is evicted.
    const result = Promise.reject<T>(new Error('Too many pending requests. Try again shortly.'))
    if (!answers.has(key)) {
      answersOf(caller, pool.refusals, pool.limit - 1).set(key, {
        result,
        settledAt: performance.now()
      })
    }
    return result
  }
  const result = write()
  const answer: Answer = { result, settledAt: null }
  answers.set(key, answer)
  const settle = () => {
    answer.settledAt = performance.now()
    // A slow action may have started first but just become available to the phone.
    if (pool && answers.get(key) === answer) {
      answers.delete(key)
      answers.set(key, answer)
    }
  }
  result.then(settle, settle)
  return result
}

/** Drops a kept answer so a client retrying a failed write reaches the target again instead of replaying. */
export function forgetClientWriteAnswer(
  method: string,
  id: string | undefined,
  caller: Caller
): void {
  if (id === undefined) {
    return
  }
  const pool = dedicated.get(method)
  const key = answerKey(method, id, caller)
  answersOf(caller, pool?.writes).delete(key)
  pool?.refusals.get(caller.runtime)?.delete(key)
}

/** The result of an earlier write, waiting for one that still runs; undefined when this host has none. */
export function readClientWriteAnswer(
  method: string,
  id: string,
  caller: Caller
): Promise<unknown> | undefined {
  const pool = dedicated.get(method)
  const key = answerKey(method, id, caller)
  const answer = answersOf(caller, pool?.writes).get(key)
  if (answer || !pool?.refusals.has(caller.runtime)) {
    return answer?.result
  }
  return answersOf(caller, pool.refusals).get(key)?.result
}
