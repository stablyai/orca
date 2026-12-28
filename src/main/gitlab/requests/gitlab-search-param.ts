export function gitLabSearchParam(query: string | undefined, referenceSigil: '#' | '!'): string {
  const trimmed = query?.trim()
  if (!trimmed) {
    return ''
  }
  // GitLab text search does not interpret #N/!N references; use the IID filter for them.
  const reference = /^([#!])(\d+)$/.exec(trimmed)
  return reference?.[1] === referenceSigil
    ? `&iids[]=${reference[2]}`
    : `&search=${encodeURIComponent(trimmed)}`
}
