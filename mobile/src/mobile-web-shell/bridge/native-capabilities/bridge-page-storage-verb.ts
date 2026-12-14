import * as z from 'zod'
import { PAGE_STORAGE_MAX_KEY_CHARS } from '../../page-storage/page-storage-keys'

// A page's own stored value by key, as the shell's page storage keeps it.
export const storageReadParamsSchema = z.strictObject({
  key: z.string().min(1).max(PAGE_STORAGE_MAX_KEY_CHARS)
})
export const storageReadResultSchema = z.strictObject({ value: z.string().nullable() })
