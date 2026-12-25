// Drive files as the Drive, Docs and Sheets commands name them: an id or any Google link to one,
// a folder also by its name, and one summary shape for every answer.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { DriveFileSummary } from '../../shared/google/google-files-types'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'

export const DRIVE = 'https://www.googleapis.com/drive/v3'
export const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3'
export const FOLDER_TYPE = 'application/vnd.google-apps.folder'
export const DOC_TYPE = 'application/vnd.google-apps.document'
export const SHEET_TYPE = 'application/vnd.google-apps.spreadsheet'
export const SLIDES_TYPE = 'application/vnd.google-apps.presentation'
export const SHORTCUT_TYPE = 'application/vnd.google-apps.shortcut'
export const FILE_FIELDS =
  'id,name,mimeType,modifiedTime,size,owners(displayName,emailAddress),webViewLink,parents,shortcutDetails(targetId,targetResourceKey)'

export const DriveFileSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    mimeType: z.string(),
    modifiedTime: z.string().optional(),
    size: z.string().optional(),
    owners: z
      .array(z.object({ displayName: z.string().optional(), emailAddress: z.string().optional() }))
      .optional(),
    webViewLink: z.string().optional(),
    parents: z.array(z.string()).optional(),
    shortcutDetails: z
      .object({ targetId: z.string().optional(), targetResourceKey: z.string().optional() })
      .optional()
  })
)
export type DriveFile = z.infer<typeof DriveFileSchema>

// Drive ids are long; a short word is a folder's name, never an id.
const ID = /^[A-Za-z0-9_-]{19,}$/
const LINKED_ID = [
  /\/(?:document|spreadsheets|presentation|drawings|forms|file)\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/,
  /\/folders\/([A-Za-z0-9_-]+)/
]

/** The id in a Drive, Docs or Sheets link, or the id itself; null for anything else. */
export function driveIdOf(ref: string): string | null {
  const trimmed = ref.trim()
  if (/^https:\/\/(docs|drive|sheets)\.google\.com\//.test(trimmed)) {
    // URL deletes line breaks and tabs, which would glue the next pasted line onto the id.
    const url = new URL(trimmed.replace(/[\t\r\n].*/s, ''))
    for (const pattern of LINKED_ID) {
      const id = pattern.exec(url.pathname)?.[1]
      if (id) {
        return id
      }
    }
    const id = /^[A-Za-z0-9_-]+/.exec(url.searchParams.get('id') ?? '')?.[0]
    if (id) {
      return id
    }
    throw new GoogleToolError(
      'That Google link has no file id Orca can use. Use the id `orca drive search` prints.'
    )
  }
  return ID.test(trimmed) ? trimmed : null
}

/** A file's id from its id or link. */
export function requireDriveId(ref: string, what = 'file'): string {
  const id = driveIdOf(ref)
  if (!id) {
    throw new GoogleToolError(
      `"${sliceAtCodeUnitLimit(ref.trim(), 80)}" isn't a Google ${what} id or link. \`orca drive search <words>\` finds one.`
    )
  }
  return id
}

export type DriveRef = { id: string; link?: string; headers?: Record<string, string> }

/**
 * A file's id from its id or link, with the header that carries a link's resource key and a link
 * that keeps it: Drive hides a link-shared file from a reader who hasn't opened it yet unless
 * every request names it.
 */
export function requireDriveRef(ref: string): DriveRef {
  return driveRef(requireDriveId(ref), URL.parse(ref.trim())?.searchParams.get('resourcekey'))
}

const RESOURCE_KEY_HEADER = 'X-Goog-Drive-Resource-Keys'

export function driveRef(id: string, key?: string | null): DriveRef {
  return key && /^[A-Za-z0-9_-]+$/.test(key)
    ? {
        id,
        link: `https://drive.google.com/file/d/${id}/view?resourcekey=${key}`,
        headers: { [RESOURCE_KEY_HEADER]: `${id}/${key}` }
      }
    : { id }
}

export function resourceKeyHeaders(
  ...sources: (Record<string, string> | undefined)[]
): Record<string, string> | undefined {
  const pairs = [
    ...new Set(
      sources.flatMap((headers) => headers?.[RESOURCE_KEY_HEADER]?.split(',') ?? []).filter(Boolean)
    )
  ]
  return pairs.length > 0 ? { [RESOURCE_KEY_HEADER]: pairs.join(',') } : undefined
}

export const driveQuoted = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/** Drive's own options for files in shared drives too. */
export function allDrives(url: URL): URL {
  url.searchParams.set('supportsAllDrives', 'true')
  return url
}

async function findDriveFile(
  api: GoogleApi,
  id: string,
  headers?: Record<string, string>
): Promise<DriveFile | null> {
  const url = allDrives(new URL(`${DRIVE}/files/${encodeURIComponent(id)}`))
  url.searchParams.set('fields', FILE_FIELDS)
  return api.find('drive', url.toString(), parseGoogleJson(DriveFileSchema), headers)
}

export async function getDriveFile(
  api: GoogleApi,
  id: string,
  headers?: Record<string, string>
): Promise<DriveFile> {
  const file = await findDriveFile(api, id, headers)
  if (!file) {
    throw unseenDriveFile(api, id)
  }
  return file
}

const unseenDriveFile = (api: GoogleApi, id: string) =>
  new GoogleToolError(
    `No Drive file ${id} that ${api.email} can see. Check the id, or whether it was shared with this account.`
  )

const MAX_FOLDER_LIST_PAGES = 20
const MAX_FOLDER_CANDIDATES = 5

/** A folder by id, link, name, or "root" for My Drive; a name matching several is refused. */
export async function resolveFolder(
  api: GoogleApi,
  ref: string,
  purpose: 'destination' | 'search' = 'destination'
): Promise<{ id: string; name: string; headers?: Record<string, string> }> {
  const trimmed = ref.trim()
  if (/^(root|my drive)$/i.test(trimmed)) {
    return { id: 'root', name: 'My Drive' }
  }
  const id = driveIdOf(trimmed)
  if (id) {
    // A bare id-shaped ref may be a folder's name instead; a link only ever names an id.
    const headers = id !== trimmed ? requireDriveRef(trimmed).headers : undefined
    const file =
      id === trimmed ? await findDriveFile(api, id) : await getDriveFile(api, id, headers)
    if (file) {
      if (file.mimeType !== FOLDER_TYPE) {
        throw new GoogleToolError(`${inlineName(file.name)} is a file, not a folder.`)
      }
      return { id: file.id, name: file.name, ...(headers ? { headers } : {}) }
    }
  }
  const url = allDrives(new URL(`${DRIVE}/files`))
  url.searchParams.set(
    'q',
    `mimeType = '${FOLDER_TYPE}' and name = ${driveQuoted(trimmed)} and trashed = false`
  )
  url.searchParams.set(
    'fields',
    purpose === 'search'
      ? 'nextPageToken,files(id,name)'
      : 'nextPageToken,incompleteSearch,files(id,name)'
  )
  url.searchParams.set('pageSize', String(MAX_FOLDER_CANDIDATES))
  url.searchParams.set('includeItemsFromAllDrives', 'true')
  url.searchParams.set('corpora', 'allDrives')
  const readPage = parseGoogleJson(
    z.object({
      files: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
      nextPageToken: z.string().optional(),
      incompleteSearch: z.boolean().optional()
    })
  )
  const matches = new Map<string, { id: string; name: string }>()
  const tokens = new Set<string>()
  for (;;) {
    const page = await api.get('drive', url.toString(), readPage)
    for (const folder of page.files) {
      matches.set(folder.id, folder)
      if (matches.size === MAX_FOLDER_CANDIDATES) {
        break
      }
    }
    if (matches.size > 1) {
      throw new GoogleToolError(
        `Several folders are named "${inlineName(trimmed)}". Pass one of their ids (${[...matches.keys()].join(', ')}).`
      )
    }
    // A read-only search can show partial results. A write needs an unambiguous target.
    if (purpose === 'search' && matches.size > 0) {
      break
    }
    const token = page.nextPageToken
    if (
      page.incompleteSearch ||
      (token && (tokens.has(token) || tokens.size + 1 >= MAX_FOLDER_LIST_PAGES))
    ) {
      if (purpose === 'search') {
        break
      }
      throw new GoogleToolError(
        `Drive returned an incomplete folder search for "${inlineName(trimmed)}". Pass the folder id or link.`
      )
    }
    if (!token) {
      break
    }
    tokens.add(token)
    url.searchParams.set('pageToken', token)
  }
  const [only] = matches.values()
  if (!only) {
    if (id) {
      throw unseenDriveFile(api, id)
    }
    throw new GoogleToolError(
      `No folder named "${inlineName(trimmed)}" in ${api.email}'s Drive. \`orca drive search\` finds it; \`orca drive mkdir\` makes one.`
    )
  }
  return only
}

const inlineName = (name: string) => sliceAtCodeUnitLimit(name.replace(/[\r\n"]+/g, ' '), 120)

export function summarize(file: DriveFile): DriveFileSummary {
  const owner = file.owners?.[0]
  const modifiedAt = file.modifiedTime ? Date.parse(file.modifiedTime) : Number.NaN
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    ...(Number.isFinite(modifiedAt) ? { modifiedAt } : {}),
    ...(file.size !== undefined && Number.isFinite(Number(file.size))
      ? { size: Number(file.size) }
      : {}),
    ...(owner ? { owner: owner.emailAddress ?? owner.displayName ?? '' } : {}),
    ...(file.webViewLink ? { link: file.webViewLink } : {})
  }
}

/** One multipart body: the file's details as JSON, then its bytes. */
export function multipart(
  metadata: Record<string, unknown>,
  media: { body: Buffer; contentType: string }
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = `orca-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
  const head = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${media.contentType}`,
    '',
    ''
  ].join('\r\n')
  return {
    body: new Uint8Array(
      Buffer.concat([Buffer.from(head), media.body, Buffer.from(`\r\n--${boundary}--`)])
    ),
    contentType: `multipart/related; boundary=${boundary}`
  }
}

/** Google files saved as the Office or image file a person would download. */
export const EXPORTS: Record<string, { type: string; extension: string }> = {
  [DOC_TYPE]: {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extension: 'docx'
  },
  [SHEET_TYPE]: {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx'
  },
  [SLIDES_TYPE]: {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    extension: 'pptx'
  },
  'application/vnd.google-apps.drawing': { type: 'image/png', extension: 'png' }
}

export const fileUrl = (id: string, suffix = '') =>
  allDrives(new URL(`${DRIVE}/files/${encodeURIComponent(id)}${suffix}`))
