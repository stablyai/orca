export function detailContextQuery(includeContext: boolean, readingReviews: boolean): string {
  const reviews = `latestOpinionatedReviews(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { state viewerDidAuthor author { login } }
  }`
  if (readingReviews) {
    return `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) { ${reviews} }
      }
    }`
  }
  const context = includeContext
    ? `pullRequest(number: $number) {
      body headRefOid baseRefOid
      participants(first: 100) {
        nodes { login avatarUrl(size: 48) ... on User { name } }
      }
      viewerDidAuthor
      ${reviews}
    }`
    : ''
  return `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    ${context}
    viewedPullRequest: pullRequest(number: $number) {
      id
      files(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path additions deletions viewerViewedState }
      }
    }
  }
}`
}
