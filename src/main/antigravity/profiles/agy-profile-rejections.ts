import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { generationCache, privateEntry } from '../antigravity-private-file'
import { accountLedger } from './agy-profile-retirement'
import type { ProfileAccounts } from './antigravity-profile-metadata'
import { readPrivate } from './antigravity-profile-paths'

type Rejection = [id: string, updatedAt: number, rejectedAt: number]
const evidence = generationCache<Rejection[]>()
let known: { data: string; rows: Rejection[] } | undefined

export function profileRejections(data: string, root: string) {
  async function ledgerAt(file: string) {
    const previous = known
    const entry = await privateEntry(file)
    const parse = async () => {
      const rows = JSON.parse(await readPrivate(file, entry!, 4 * 1024 * 1024))
      return z.array(z.tuple([z.string(), z.number(), z.number()])).parse(rows)
    }
    const rows = entry ? await evidence(file, entry, parse) : []
    if (previous === known) {
      known = { data, rows }
    }
    return rows
  }
  const signedOut = async () =>
    (await privateEntry(join(root, '.locks'))) ? accountLedger(root, ledgerAt) : []
  async function update(
    file: string,
    state: ProfileAccounts,
    event?: { id: string; at: number; accepted: boolean }
  ) {
    const old = await ledgerAt(file)
    const rows = new Map(
      old.filter(([id, time]) => state.byId.get(id)?.updatedAt === time).map((r) => [r[0], r])
    )
    if (event) {
      const { id, at, accepted } = event
      const previous = rows.get(id)
      if (at > (previous?.[2] ?? -1)) {
        if (accepted) {
          rows.delete(id)
        } else {
          rows.set(id, [id, state.byId.get(id)!.updatedAt, at])
        }
      }
    } else {
      // Only a row just read from the legacy vault carries this key, including an explicit clear.
      for (const row of state.accounts) {
        if ('signedOutAt' in row) {
          const { id, updatedAt, signedOutAt } = row
          delete row.signedOutAt
          if (signedOutAt !== undefined && signedOutAt >= updatedAt) {
            rows.set(id, [id, updatedAt, signedOutAt])
          } else {
            rows.delete(id)
          }
        }
      }
    }
    const next = [...rows.values()]
    if (!isDeepStrictEqual(old, next)) {
      await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(next), 0o600)
    }
    known = { data, rows: next }
    const id = event?.id ?? state.selectedAccountId
    return !!id && old.some(([key]) => key === id) !== rows.has(id)
  }
  const mayBeRejected = (id: string) =>
    known?.data !== data || known.rows.some(([key]) => key === id)
  return { signedOut, ledgerAt, update, mayBeRejected }
}
