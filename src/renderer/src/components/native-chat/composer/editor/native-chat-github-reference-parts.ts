import {
  GITHUB_REFERENCE_NODE,
  type githubReferencesByOffset,
  splitGitHubReferenceTokens
} from '../../../../../../shared/native-chat/input/composer/native-chat-github-reference'

export function githubPromptNodeParts(
  type: string | undefined,
  attrs: Readonly<Record<string, unknown>> | undefined,
  value: string,
  references: ReturnType<typeof githubReferencesByOffset>,
  start: number
): ReturnType<typeof splitGitHubReferenceTokens> | null {
  if (type === GITHUB_REFERENCE_NODE) {
    const reference = references.get(start)
    if (!reference || reference.token !== value) {
      return [value]
    }
    return reference.url === attrs?.url ? null : [reference]
  }
  if (type !== 'text' || !references.size || !value.includes('[')) {
    return null
  }
  const parts = splitGitHubReferenceTokens(value, references, start)
  return parts.some((part) => typeof part !== 'string') ? parts : null
}
