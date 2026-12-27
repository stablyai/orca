import { storageCapacityErrorCode } from '../../../../shared/errors/storage-capacity-error'

/** A receipt read proved nothing when the chat database could not be read, but storage full names why. */
export function commandReceiptReadFailure(error: unknown): 'journalStorageFull' | 'unknown' {
  return storageCapacityErrorCode(error) ? 'journalStorageFull' : 'unknown'
}
