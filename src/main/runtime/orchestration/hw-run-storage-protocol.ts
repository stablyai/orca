import type { HwRunPrincipal, HwRunProjectState } from './hw-run-admission'
import type { createHwRunJobJournal } from './hw-run-job-journal'

type Journal = ReturnType<typeof createHwRunJobJournal>
type Storage = Journal & {
  open: () => void
  projectState: (principal: HwRunPrincipal, repoId: string) => HwRunProjectState | undefined
}

export type HwRunStorageOperation = keyof Storage
export type HwRunStorageValue<K extends HwRunStorageOperation> = ReturnType<Storage[K]>
export type HwRunStorageArgs<K extends HwRunStorageOperation> = Parameters<Storage[K]>
export type HwRunStorageRequest = {
  [K in HwRunStorageOperation]: { id: number; op: K; args: HwRunStorageArgs<K> }
}[HwRunStorageOperation]
export type HwRunStorageResponse =
  | { id: number; ok: true; value: HwRunStorageValue<HwRunStorageOperation> }
  | { id: number; ok: false; error: string }

export type HwRunStoragePaths = { policyPath: string; journalPath: string }
export type HwRunJournalAccess = {
  [K in keyof Journal]: (
    ...args: HwRunStorageArgs<K>
  ) => HwRunStorageValue<K> | Promise<HwRunStorageValue<K>>
}
