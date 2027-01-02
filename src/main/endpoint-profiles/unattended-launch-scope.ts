import { AsyncLocalStorage } from 'node:async_hooks'

const scope = new AsyncLocalStorage<true>()

/** Marks launches started inside `work` as automation runs; they skip an endpoint profile its owner did not open to automations. */
export function runUnattendedLaunch<T>(work: () => T): T {
  return scope.run(true, work)
}

export function isUnattendedLaunch(): boolean {
  return scope.getStore() === true
}
