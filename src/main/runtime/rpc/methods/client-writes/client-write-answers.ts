// Longer than a phone waits to reconnect before it stops asking.
const ANSWER_TTL_MS = 20 * 60_000
const MAX_ANSWERS = 256

type Caller = { runtime: object; pairedDeviceId?: string }
type Answer = { result: Promise<unknown>; settledAt: number | null; pairedDeviceId?: string }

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

// A burst from one pairing must leave room for another to launch and recover a reply.
function reserveForkSlot(answers: Map<string, Answer>, caller: Caller): boolean {
  const perCaller = MAX_ANSWERS / 2
  if (answers.size < perCaller) {
    return true
  }
  let count = 0
  let oldest: string | undefined
  let oldestOwn: string | undefined
  for (const [key, answer] of answers) {
    const own = answer.pairedDeviceId === caller.pairedDeviceId
    if (own) {
      count++
    }
    if (answer.settledAt !== null) {
      oldest ??= key
      if (own) {
        oldestOwn ??= key
      }
    }
  }
  if (count < perCaller && answers.size < MAX_ANSWERS) {
    return true
  }
  const evict = oldestOwn ?? (count < perCaller ? oldest : undefined)
  return evict !== undefined && answers.delete(evict)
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
  const fork = method === 'session.tabs.createTerminal'
  const limit = pool && !fork ? MAX_ANSWERS - 1 : MAX_ANSWERS
  const answers = answersOf(caller, pool?.writes, limit)
  pool?.refusals.get(caller.runtime)?.delete(key)
  // Refuse before executing instead of forgetting an in-flight result.
  if (pool && (fork ? !reserveForkSlot(answers, caller) : answers.size >= MAX_ANSWERS)) {
    // A client can lose this refusal too. Keep it separately so no pending answer is evicted.
    const error = new Error('Too many pending requests. Try again shortly.')
    if (fork) {
      Object.assign(error, { code: 'mutation_ledger_full', data: { effectsApplied: false } })
    }
    const result = Promise.reject<T>(error)
    if (!answers.has(key)) {
      const refusals = answersOf(caller, pool.refusals, limit)
      if (!fork || reserveForkSlot(refusals, caller)) {
        refusals.set(key, {
          result,
          settledAt: performance.now(),
          pairedDeviceId: caller.pairedDeviceId
        })
      }
    }
    return result
  }
  const result = write()
  const answer: Answer = { result, settledAt: null, pairedDeviceId: caller.pairedDeviceId }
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
