import { AsyncLocalStorage } from 'node:async_hooks'

export const hostedAutomationId = new AsyncLocalStorage<string>()
