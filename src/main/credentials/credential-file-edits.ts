import { readFile } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { inCredentialFileOrder, stageCredentialFile } from './credential-file-io'

const CREDENTIAL_CHANGED_ERROR = 'This changed since you looked, so nothing was saved.'

type Snapshot = Buffer | 'absent' | 'unreadable'
type ActiveEdit = { replacesKey: boolean; expected?: Snapshot }
type StageOptions = { durable?: boolean; createDirectory?: boolean }

export type CredentialFileEdit = {
  ready: Promise<void>
  publish: (bytes: Buffer, options?: StageOptions) => Promise<void>
  end: () => void
}

async function readSnapshot(path: string): Promise<Snapshot> {
  return readFile(path).catch((error) => (isDefinitiveAbsence(error) ? 'absent' : 'unreadable'))
}

const sameSnapshot = (a: Snapshot | undefined, b: Snapshot): boolean =>
  a !== undefined && (Buffer.isBuffer(a) && Buffer.isBuffer(b) ? a.equals(b) : a === b)

export function createCredentialFileEdits(getPath: () => string, getQueueKey = getPath) {
  const active: ActiveEdit[] = []
  const drop = (entry: ActiveEdit): void => {
    const i = active.indexOf(entry)
    if (i !== -1) {
      active.splice(i, 1)
    }
  }
  const land = (entry: ActiveEdit, next: Buffer | 'absent'): void => {
    const i = active.indexOf(entry)
    if (i === -1) {
      return
    }
    for (let j = i + 1; j < active.length; j += 1) {
      if (active[j].replacesKey) {
        active[j].expected = next
      }
    }
    active.splice(0, i + 1)
  }

  return {
    begin(replacesKey: boolean): CredentialFileEdit {
      const path = getPath()
      const entry: ActiveEdit = { replacesKey }
      active.push(entry)
      const ready = inCredentialFileOrder(getQueueKey(), async () => {
        if (entry.expected === undefined && active.includes(entry)) {
          entry.expected = await readSnapshot(path)
        }
      })
      const canPublish = async () =>
        active.includes(entry) && sameSnapshot(entry.expected, await readSnapshot(path))
      return {
        ready,
        async publish(bytes, options) {
          if (!(await canPublish())) {
            throw new Error(CREDENTIAL_CHANGED_ERROR)
          }
          let ok = false
          await stageCredentialFile(path, bytes, {
            ...options,
            shouldPublish: async () => (ok = await canPublish())
          })
          if (!ok) {
            throw new Error(CREDENTIAL_CHANGED_ERROR)
          }
          land(entry, bytes)
        },
        end: () => drop(entry)
      }
    },
    remove(run: () => Promise<void>): Promise<void> {
      const entry: ActiveEdit = { replacesKey: true }
      active.push(entry)
      return inCredentialFileOrder(getQueueKey(), async () => {
        await run()
        land(entry, 'absent')
      }).finally(() => drop(entry))
    }
  }
}
