const GENERATION_OPERATIONS_BY_METHOD = new Map<string, 'commitMessage' | 'pullRequest'>([
  ['git.generateCommitMessage', 'commitMessage'],
  ['git.generatePullRequestFields', 'pullRequest']
])

export function relayedSourceControlGenerationOperation(
  method: string
): 'commitMessage' | 'pullRequest' | undefined {
  return GENERATION_OPERATIONS_BY_METHOD.get(method)
}
