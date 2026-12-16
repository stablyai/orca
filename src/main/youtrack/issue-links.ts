import { issuePath } from './client'
import { isRawRecord, rawRecords } from './raw-record'
import { youtrackRequest, type YouTrackCredentials } from './youtrack-request'

export type YouTrackLinkIssue = { id: string; idReadable: string; projectId: string | null }
type LinkDirection = { id: string; label: string; localized: unknown; isParent: boolean }

export async function readYouTrackLinkIssue(
  credentials: YouTrackCredentials,
  idReadable: string
): Promise<YouTrackLinkIssue> {
  const raw = await youtrackRequest(
    credentials,
    `${issuePath(idReadable)}?fields=id,idReadable,project(id)`
  )
  if (!isRawRecord(raw) || typeof raw.id !== 'string' || typeof raw.idReadable !== 'string') {
    throw new Error(`YouTrack did not return the identity of ${idReadable}.`)
  }
  const projectId =
    isRawRecord(raw.project) && typeof raw.project.id === 'string' ? raw.project.id : null
  return { id: raw.id, idReadable: raw.idReadable, projectId }
}

export async function resolveYouTrackLinkDirection(
  credentials: YouTrackCredentials,
  label: string,
  builtinParent = false
): Promise<LinkDirection> {
  const fields =
    'id,name,directed,sourceToTarget,targetToSource,localizedSourceToTarget,localizedTargetToSource'
  const directions: LinkDirection[] = []
  const pageSize = 42
  for (let skip = 0; ; skip += pageSize) {
    const raw = await youtrackRequest(
      credentials,
      `/api/issueLinkTypes?fields=${fields}&$top=${pageSize}&$skip=${skip}`
    )
    if (!Array.isArray(raw)) {
      throw new Error('YouTrack did not return its issue link types.')
    }
    for (const type of rawRecords(raw)) {
      if (typeof type.id !== 'string' || typeof type.directed !== 'boolean') {
        continue
      }
      if (typeof type.sourceToTarget === 'string' && type.sourceToTarget) {
        directions.push({
          id: type.directed ? `${type.id}s` : type.id,
          label: type.sourceToTarget,
          localized: type.localizedSourceToTarget,
          isParent: type.directed && type.name === 'Subtask'
        })
      }
      if (type.directed && typeof type.targetToSource === 'string' && type.targetToSource) {
        directions.push({
          id: `${type.id}t`,
          label: type.targetToSource,
          localized: type.localizedTargetToSource,
          isParent: false
        })
      }
    }
    if (raw.length < pageSize) {
      break
    }
  }

  const wanted = label.trim().toLowerCase()
  const matches = directions.filter((direction) =>
    builtinParent
      ? direction.isParent
      : [direction.label, direction.localized].some(
          (name) => typeof name === 'string' && name.toLowerCase() === wanted
        )
  )
  if (matches.length !== 1) {
    const available = [...new Set(directions.map(({ label }) => label))].join(', ') || 'none'
    throw new Error(
      `YouTrack could not resolve "${label}" to one link direction. Available: ${available}.`
    )
  }
  return matches[0]
}

export async function addYouTrackIssueLink(
  credentials: YouTrackCredentials,
  source: Pick<YouTrackLinkIssue, 'id'>,
  target: Pick<YouTrackLinkIssue, 'id'>,
  linkId: string
): Promise<void> {
  if (source.id === target.id) {
    throw new Error('Choose two different YouTrack issues to link.')
  }
  await youtrackRequest(
    credentials,
    `${issuePath(source.id)}/links/${encodeURIComponent(linkId)}/issues`,
    {
      method: 'POST',
      body: JSON.stringify({ id: target.id })
    }
  )
}
