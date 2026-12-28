import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'

const operations = new Map<string, Promise<void>>()

// The browser has one pairing. Keep it alive through both a column save and its card writes.
export function withWebBoardPairing<T>(operation: () => Promise<T>): Promise<T> {
  return runKeyedSerializedOperation(operations, 'board', operation)
}
