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
const dedicated = new Map<string, { writes: AnswersByRuntime; refusals: AnswersByRuntime }>([
  ['session.tabs.createTerminal', { writes: new WeakMap(), refusals: new WeakMap() }],
  ['terminal.send', { writes: new WeakMap(), refusals: new WeakMap() }],
  ['automation.runNow', { writes: new WeakMap(), refusals: new WeakMap() }],
  ['automation.rerun', { writes: new WeakMap(), refusals: new WeakMap() }]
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
  const answers = answersOf(caller, pool?.writes, pool ? MAX_ANSWERS - 1 : MAX_ANSWERS)
  pool?.refusals.get(caller.runtime)?.delete(key)
  // Only unresolved writes remain. Refuse before executing instead of forgetting an in-flight result.
  if (pool && answers.size >= MAX_ANSWERS) {
    // A phone can lose this refusal too. Keep it separately so no pending answer is evicted.
    const error = new Error('Too many pending requests. Try again shortly.')
    if (method === 'session.tabs.createTerminal') {
      Object.assign(error, { code: 'mutation_ledger_full', data: { effectsApplied: false } })
    }
    const result = Promise.reject<T>(error)
    if (!answers.has(key)) {
      answersOf(caller, pool.refusals, MAX_ANSWERS - 1).set(key, {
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
