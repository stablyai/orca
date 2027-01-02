const FIELD_VALUES_PAGE_SIZE = 100
const MAX_GITHUB_ASSIGNEES = 10

export const FIELD_CONFIG_FRAGMENT = `
fragment FieldConfig on ProjectV2FieldConfiguration {
  __typename
  ... on ProjectV2Field { id name dataType }
  ... on ProjectV2SingleSelectField {
    id
    name
    dataType
    options { id name color }
  }
  ... on ProjectV2IterationField {
    id
    name
    dataType
    configuration {
      iterations { id title startDate duration }
      completedIterations { id title startDate duration }
    }
  }
}
`

export function itemContentSelection(
  includeParent: boolean,
  includeSubIssuesSummary: boolean
): string {
  const parentFrag = includeParent ? 'parent { number title url }' : ''
  const subIssuesSummaryFrag = includeSubIssuesSummary
    ? 'subIssuesSummary { completed total percentCompleted }'
    : ''
  return `
    __typename
    ... on Issue {
      id
      number
      title
      url
      state
      stateReason
      repository { nameWithOwner }
      assignees(first:${MAX_GITHUB_ASSIGNEES}) { nodes { login name avatarUrl } }
      labels(first:10) { nodes { name color } }
      issueType { id name color description }
      ${parentFrag}
      ${subIssuesSummaryFrag}
    }
    ... on PullRequest {
      id
      number
      title
      url
      state
      isDraft
      repository { nameWithOwner }
      assignees(first:${MAX_GITHUB_ASSIGNEES}) { nodes { login name avatarUrl } }
      labels(first:10) { nodes { name color } }
    }
    ... on DraftIssue { id title body }
  `
}

// At 100 items × 100 fields, ten linked PRs add at most 100k nodes to the 500k query budget.
export function fieldValuesSelection(
  includeLinkedPullRequests: boolean,
  includeIssueFields: boolean
): string {
  const linkedPullRequestsFrag = includeLinkedPullRequests
    ? `
      ... on ProjectV2ItemFieldPullRequestValue {
        pullRequests(first:10) {
          totalCount
          nodes { number title url }
        }
      }
    `
    : ''
  // GitHub crashes the items query when an issue-field single select is asked for options.
  const issueFieldsFrag = includeIssueFields
    ? `
      ... on ProjectV2ItemIssueFieldValue {
        field {
          __typename
          ... on ProjectV2FieldCommon { id name dataType }
        }
        issueFieldValue {
          __typename
          ... on IssueFieldDateValue { date: value }
          ... on IssueFieldTextValue { text: value }
          ... on IssueFieldNumberValue { number: value }
          ... on IssueFieldSingleSelectValue { optionId name color }
        }
      }
    `
    : ''
  return `
  fieldValues(first:${FIELD_VALUES_PAGE_SIZE}) {
    pageInfo { hasNextPage }
    nodes {
      __typename
      ... on ProjectV2ItemFieldSingleSelectValue { field { ...FieldConfig } name color optionId }
      ... on ProjectV2ItemFieldIterationValue    { field { ...FieldConfig } title startDate duration iterationId }
      ... on ProjectV2ItemFieldTextValue         { field { ...FieldConfig } text }
      ... on ProjectV2ItemFieldNumberValue       { field { ...FieldConfig } number }
      ... on ProjectV2ItemFieldDateValue         { field { ...FieldConfig } date }
      ... on ProjectV2ItemFieldLabelValue        { field { ...FieldConfig } labels(first:10) { nodes { name color } } }
      ... on ProjectV2ItemFieldUserValue         { field { ...FieldConfig } users(first:${MAX_GITHUB_ASSIGNEES}) { nodes { login name avatarUrl } } }
      ... on ProjectV2ItemFieldMilestoneValue    { field { ...FieldConfig } milestone { title } }
      ${linkedPullRequestsFrag}
      ${issueFieldsFrag}
    }
  }
`
}
