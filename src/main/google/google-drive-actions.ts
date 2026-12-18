// Explicit changes to one Drive file. Google enforces the selected account's permissions.
import type { DriveWriteView } from '../../shared/google/google-files-types'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import {
  DriveFileSchema,
  DRIVE,
  allDrives,
  SHORTCUT_TYPE,
  getDriveFile,
  FOLDER_TYPE,
  resolveFolder,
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

/** Folder names retain the existing ambiguity checks; links retain their resource keys. */
async function actionFolder(api: GoogleApi, wanted = 'root') {
  if (/^https:\/\/(docs|drive|sheets)\.google\.com\//.test(wanted.trim())) {
    const ref = requireDriveRef(wanted)
    const file = await getDriveFile(api, ref.id, ref.headers)
    if (file.mimeType !== FOLDER_TYPE) {
      throw new GoogleToolError('The destination is a file. Choose a Drive folder.')
    }
    return { folder: { id: file.id, name: file.name }, headers: ref.headers }
  }
  return { folder: await resolveFolder(api, wanted), headers: undefined }
}

function resourceKeys(...values: (Record<string, string> | undefined)[]) {
  const keys = values.flatMap((value) => value?.['X-Goog-Drive-Resource-Keys'] ?? [])
  return keys.length ? { 'X-Goog-Drive-Resource-Keys': keys.join(',') } : undefined
}

export async function copyDrive(
  api: GoogleApi,
  args: { ref: string; name: string; folder?: string }
): Promise<DriveWriteView> {
  const ref = requireDriveRef(args.ref)
  const source = await getDriveFile(api, ref.id, ref.headers)
  if (source.mimeType === FOLDER_TYPE) {
    throw new GoogleToolError('Drive copies files, not folder trees. Choose a file to copy.')
  }
  const { folder, headers } = await actionFolder(api, args.folder)
  const url = fileUrl(ref.id, '/copy')
  url.searchParams.set('fields', FILE_FIELDS)
  const file = await api.send(
    'drive',
    {
      method: 'POST',
      url: url.toString(),
      headers: resourceKeys(ref.headers, headers),
      json: { name: args.name, parents: [folder.id] }
    },
    parseGoogleJson(DriveFileSchema)
  )
  return { account: api.email, file: summarize(file), done: 'Copied', folder }
}

export async function trashDrive(api: GoogleApi, args: { ref: string }): Promise<DriveWriteView> {
  const ref = requireDriveRef(args.ref)
  const url = fileUrl(ref.id)
  url.searchParams.set('fields', FILE_FIELDS)
  const file = await api.send(
    'drive',
    {
      method: 'PATCH',
      url: url.toString(),
      headers: ref.headers,
      json: { trashed: true }
    },
    parseGoogleJson(DriveFileSchema)
  )
  return { account: api.email, file: summarize(file), done: 'Moved to trash' }
}

export async function restoreDrive(api: GoogleApi, args: { ref: string }): Promise<DriveWriteView> {
  const ref = requireDriveRef(args.ref)
  const url = fileUrl(ref.id)
  url.searchParams.set('fields', FILE_FIELDS)
  const file = await api.send(
    'drive',
    {
      method: 'PATCH',
      url: url.toString(),
      headers: ref.headers,
      json: { trashed: false }
    },
    parseGoogleJson(DriveFileSchema)
  )
  return { account: api.email, file: summarize(file), done: 'Restored from trash' }
}

export async function shortcutDrive(
  api: GoogleApi,
  args: { ref: string; name?: string; folder?: string; askedBy?: string | null }
): Promise<DriveWriteView> {
  const ref = requireDriveRef(args.ref)
  const target = await getDriveFile(api, ref.id, ref.headers)
  if (target.mimeType === SHORTCUT_TYPE) {
    throw new GoogleToolError('Choose the original file or folder, not an existing shortcut.')
  }
  const { folder, headers } = await actionFolder(api, args.folder)
  const url = allDrives(new URL(`${DRIVE}/files`))
  url.searchParams.set('fields', FILE_FIELDS)
  const file = await api.send(
    'drive',
    {
      method: 'POST',
      url: url.toString(),
      headers: resourceKeys(ref.headers, headers),
      json: {
        name: args.name ?? target.name,
        mimeType: SHORTCUT_TYPE,
        parents: [folder.id],
        shortcutDetails: { targetId: target.id },
        ...(args.askedBy ? { description: args.askedBy } : {})
      }
    },
    parseGoogleJson(DriveFileSchema)
  )
  return {
    account: api.email,
    file: summarize(file),
    done: `Created shortcut to ${target.id}`,
    folder
  }
}
