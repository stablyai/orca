import { AsyncLocalStorage } from 'node:async_hooks'

const folderReadBudget = new AsyncLocalStorage<() => void>()

export function withWorkspaceFolderReadBudget<T>(
  checkpoint: () => void,
  run: () => Promise<T>
): Promise<T> {
  return folderReadBudget.run(checkpoint, run)
}

export function budgetedWorkspaceFolderRead<Value>(read: (path: string) => Promise<Value>) {
  return (path: string): Promise<Value> => {
    folderReadBudget.getStore()?.()
    return read(path)
  }
}
