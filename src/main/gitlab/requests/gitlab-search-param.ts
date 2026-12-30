import { parseGitLabIssueOrMRLink } from '#shared/new-workspace/gitlab-links'
import { stripGitLabSubfolder, type ProjectRef } from '../projects/project-ref-parser'

/** `#N` or `!N` for a link to one of this project's items; any other search as typed. */
function linkAsReference(search: string, projectRef: ProjectRef | null): string {
  const link = parseGitLabIssueOrMRLink(search)
  if (!link || !projectRef) {
    return search
  }
  const { host, path } = stripGitLabSubfolder(link.slug, projectRef.subfolder ?? '')
  // GitLab ignores case in project paths, so a clone URL and a web address can differ in it.
  return `${host}/${path}`.toLowerCase() === `${projectRef.host}/${projectRef.path}`.toLowerCase()
    ? `${link.type === 'mr' ? '!' : '#'}${link.number}`
    : search
}

export function gitLabSearchParam(
  query: string | undefined,
  referenceSigil: '#' | '!',
  projectRef: ProjectRef | null
): string {
  const trimmed = query?.trim()
  if (!trimmed) {
    return ''
  }
  // GitLab text search does not interpret #N/!N references or links; use the IID filter for them.
  const reference = /^([#!])(\d+)$/.exec(linkAsReference(trimmed, projectRef))
  return reference?.[1] === referenceSigil
    ? `&iids[]=${reference[2]}`
    : `&search=${encodeURIComponent(trimmed)}`
}
