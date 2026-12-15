// Explicit changes to one Drive file. Google enforces the selected account's permissions.
import type { DriveWriteView } from '../../shared/google/google-files-types'
import { parseGoogleJson, type GoogleApi } from './google-api-client'
import {
  DriveFileSchema,
  FILE_FIELDS,
  fileUrl,
  requireDriveRef,
  summarize
} from './google-drive-files'

export async function renameDrive(
  api: GoogleApi,
  args: { ref: string; name: string }
): Promise<DriveWriteView> {
  const ref = requireDriveRef(args.ref)
  const url = fileUrl(ref.id)
  url.searchParams.set('fields', FILE_FIELDS)
  const file = await api.send(
    'drive',
    {
      method: 'PATCH',
      url: url.toString(),
      headers: ref.headers,
      json: { name: args.name }
    },
    parseGoogleJson(DriveFileSchema)
  )
  return { account: api.email, file: summarize(file), done: 'Renamed' }
}
