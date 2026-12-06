import type {
  ApiKeyAuditRecord,
  ApiKeyCopyResult,
  ApiKeyDeleteResult,
  ApiKeyEditResult,
  ApiKeyEntry,
  ApiKeyFields,
  ApiKeyRevealResult,
  ApiKeysStatus,
  ApiKeyStoreResult
} from '../../../shared/api-keys/api-keys-types'

type IdArgs = { id: string }

/** Settings > API keys. No channel here hands a value out without the owner's check. */
export type ApiKeysApi = {
  getStatus: () => Promise<ApiKeysStatus>
  list: () => Promise<ApiKeyStoreResult<ApiKeyEntry[]>>
  add: (args: ApiKeyFields & { value: string; note?: string }) => Promise<ApiKeyEditResult>
  /** An empty or absent `value` keeps the saved key; `note` '' removes the note. */
  update: (
    args: ApiKeyFields & IdArgs & { value?: string; note?: string }
  ) => Promise<ApiKeyEditResult>
  delete: (args: IdArgs) => Promise<ApiKeyDeleteResult>
  reveal: (args: IdArgs) => Promise<ApiKeyRevealResult>
  copy: (args: IdArgs) => Promise<ApiKeyCopyResult>
  listAudit: (args: { entryId?: string }) => Promise<ApiKeyAuditRecord[] | null>
}
