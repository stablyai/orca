import { AsyncLocalStorage } from 'node:async_hooks'

const impliedPage = new AsyncLocalStorage<true>()

/** Runs a command whose page Orca filled in: its refs may still come from another page's snapshot. */
export function runWithImpliedPage<T>(run: () => T): T {
  return impliedPage.run(true, run)
}

export function isPageImplied(): boolean {
  return impliedPage.getStore() === true
}
