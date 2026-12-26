// Longer than a phone waits to reconnect before it stops asking.
const ANSWER_TTL_MS = 20 * 60_000
const MAX_ANSWERS = 256

type Caller = { runtime: object; pairedDeviceId?: string }
type Answer = { result: Promise<unknown>; settledAt: number | null }

/** Refusals told to a client that asked, so the dispatcher can mark them as the write's own. */
export const toldClientWriteRefusals = new WeakSet<Error>()

const answersByRuntime = new WeakMap<object, Map<string, Answer>>()

function answersOf(caller: Caller): Map<string, Answer> {
  let answers = answersByRuntime.get(caller.runtime)
  if (!answers) {
    answers = new Map()
    answersByRuntime.set(caller.runtime, answers)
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
    answersOf(caller).set(answerKey(method, id, caller), answer)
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
  return answersOf(caller).get(answerKey(method, id, caller))?.result
}
