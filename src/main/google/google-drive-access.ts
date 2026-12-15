// Inspect or change the explicitly selected file's sharing as the connected Google account.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { TOOL_LIST_PAGE_SIZE } from '../../shared/tool-output-limits'
import type { DrivePermissionsView } from '../../shared/google/google-drive-access-types'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import { fileUrl, getDriveFile, requireDriveRef, summarize } from './google-drive-files'

const PERMISSION_FIELDS =
  'id,type,role,emailAddress,domain,displayName,allowFileDiscovery,deleted,permissionDetails(inherited,inheritedFrom,role)'
const PermissionSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    type: z.string(),
    role: z.string(),
    emailAddress: z.string().optional(),
    domain: z.string().optional(),
    displayName: z.string().optional(),
    allowFileDiscovery: z.boolean().optional(),
    deleted: z.boolean().optional(),
    permissionDetails: z
      .array(
        z.object({
          inherited: z.boolean().optional(),
          inheritedFrom: z.string().optional(),
          role: z.string().optional()
        })
      )
      .optional()
  })
)
const PermissionsSchema = lazyZodSchema(() =>
  z.object({
    permissions: z.array(PermissionSchema).default([]),
    nextPageToken: z.string().optional()
  })
)

export async function listDrivePermissions(
  api: GoogleApi,
  args: { ref: string; pageToken?: string; limit?: number }
): Promise<DrivePermissionsView> {
  const ref = requireDriveRef(args.ref)
  const file = await getDriveFile(api, ref.id, ref.headers)
  const url = fileUrl(ref.id, '/permissions')
  url.searchParams.set('fields', `nextPageToken,permissions(${PERMISSION_FIELDS})`)
  url.searchParams.set('pageSize', String(args.limit ?? TOOL_LIST_PAGE_SIZE))
  if (args.pageToken) {
    url.searchParams.set('pageToken', args.pageToken)
  }
  const page = await api.find(
    'drive',
    url.toString(),
    parseGoogleJson(PermissionsSchema),
    ref.headers
  )
  if (!page) {
    throw new GoogleToolError('The file is no longer available to list its permissions.')
  }
  return { account: api.email, ref: ref.link ?? ref.id, file: summarize(file), ...page }
}
