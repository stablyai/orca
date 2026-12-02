import { NativeChatGitHubReferenceChip } from '../links/NativeChatGitHubReferenceChip'
import { splitGitHubReferenceTokens } from '../../../../../shared/native-chat/input/composer/native-chat-github-reference'

export function NativeChatQueuedReferences({ text }: { text: string }): React.JSX.Element {
  const occurrences = new Map<string, number>()
  return (
    <>
      {splitGitHubReferenceTokens(text).map((part) => {
        if (typeof part === 'string') {
          return part
        }
        const occurrence = occurrences.get(part.url) ?? 0
        occurrences.set(part.url, occurrence + 1)
        return <NativeChatGitHubReferenceChip key={`${part.url}:${occurrence}`} url={part.url} />
      })}
    </>
  )
}
