import { join } from 'node:path'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import assert from 'node:assert/strict'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { AGY_HOST_SELECTION as sel } from '../agy-account-selection'
import { generationCache, privateEntry } from '../antigravity-private-file'
import * as paths from './antigravity-profile-paths'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
export const row = lazyZodSchema(() =>
  z.object({
    id: z.string().refine(paths.isValidAntigravityAccountId),
    email: z.string().nullable(),
    subject: z.string().nullable(),
    displayName: z.string().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    authMethod: z.string(),
    needsReauth: z.boolean(),
    retiring: z.string().optional(),
    signedOutAt: z.number().optional(),
    grant: z.string().optional()
  })
)
export const metadata = lazyZodSchema(() =>
  z
    .object({
      revision: z.string().min(1),
      accounts: z.array(row),
      selectedAccountId: z.string().min(1).nullable()
    })
    .transform((s) => ({ ...s, byId: new Map(s.accounts.map((a) => [a.id, a])) }))
    .refine((s) => s.byId.size === s.accounts.length)
    .refine((s) => s.selectedAccountId === null || s.byId.has(s.selectedAccountId))
)
export type ProfileAccounts = z.infer<typeof metadata>
export const selectedRow = (s: ProfileAccounts) => s.byId.get(s.selectedAccountId ?? '')
const cache = generationCache<ProfileAccounts>()
const launches = new InFlightPromiseDedupe<string | null>(0)
export const limit = 4 * 1024 * 1024
export function profileIndex(data: string) {
  const [root, ptr] = [paths.antigravityProfilesRoot(data), paths.antigravityHostPointerPath(data)]
  const [file, lock] = [join(root, '.accounts.json'), join(root, '.locks', 'accounts')]
  const parse = (e: NonNullable<Awaited<ReturnType<typeof privateEntry>>>) =>
    cache(file, e, async () => metadata.parse(JSON.parse(await paths.readPrivate(file, e, limit))))
  const load = () => privateEntry(file).then((e) => (e ? parse(e) : null))
  const writePtr = (d: string | null, u?: boolean) =>
    paths.writeAntigravityHostPointer(data, d, { unavailable: u })
  async function publish(state: ProfileAccounts, force = false, sync = false) {
    const [selected, key] = [selectedRow(state), state.selectedAccountId ?? '']
    const dir = selected ? paths.antigravityProfileDir(data, selected.id) : null
    const wanted = selected?.needsReauth ? 'sign-in-required' : (dir ?? paths.SYSTEM_DEFAULT)
    const matches = async (repair = false) => {
      const e = await privateEntry(ptr)
      const onErr = (x: unknown) => (repair && x instanceof TypeError ? null : Promise.reject(x))
      return !!e && (await paths.readPrivate(ptr, e).catch(onErr)) === wanted
    }
    if (!force && (await matches(true))) {
      const active = selected && !selected.needsReauth
      if (dir && active) {
        await paths.privateDirectory(dir, false)
        await paths.privateDirectory(paths.antigravityProfileAppDataDir(dir), false)
      }
      return void (
        (sync || sel.current() !== key) && sel.note(state),
        active && sel.target() !== key && sel.noteVerifiedLogin(key)
      )
    }
    await writePtr(dir, selected?.needsReauth)
    assert(await matches(), 'Incorrect host pointer.')
    sel.note(state)
  }
  async function launch(userHome: string) {
    await paths.profileContext(data, userHome)
    await paths.privateDirectory(root, true)
    await paths.profileDirectoryIdentity(root)
    const dir = join(root, '.locks')
    await paths.privateDirectory(dir, true)
    const keys = () => Promise.all([root, dir].map(paths.profileDirectoryIdentity))
    const expected = await keys()
    const checkParent = async () => assert.deepEqual(await keys(), expected)
    const readSelection = async () => {
      const state = await load()
      if (state) {
        return (await publish(state), state.selectedAccountId)
      }
      const vault = join(data, 'antigravity-accounts', 'vault')
      const prior = (await privateEntry(ptr)) ?? (await privateEntry(vault))
      assert(!prior, 'Account recovery required.')
      return null
    }
    return withFileTransactionLock(lock, readSelection, { checkParent })
  }
  return { root, ptr, file, lock, load, launch, publish, writePtr }
}
export const launchSelection = (data: string, home: string) =>
  launches.run(data, () => profileIndex(data).launch(home))
