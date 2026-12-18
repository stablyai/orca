import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'

export type LaunchWriter = (
  ...args: Parameters<RuntimePtyController['write']>
) => boolean | Promise<boolean> | void

/** The queued controller drains the iterator synchronously. Direct writers consume it inline here. */
export async function writeLaunchFrame(
  write: LaunchWriter,
  ptyId: string,
  chunks: IterableIterator<string>,
  current: () => boolean,
  afterWait?: () => Promise<boolean>
): Promise<boolean> {
  for (let next = chunks.next(); !next.done; next = chunks.next()) {
    if (!current()) {
      return false
    }
    const result = write(ptyId, next.value, 'launch', current, afterWait, chunks)
    if (result === false || (result instanceof Promise && !(await result))) {
      return false
    }
  }
  return true
}
