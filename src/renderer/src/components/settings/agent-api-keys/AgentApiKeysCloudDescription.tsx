import { useTranslate } from '@/i18n/use-translate'

/**
 * Agent API keys in an Orca Cloud build: the keys above are this computer's (and its hosts'); the
 * page's Orca Cloud part lists the keys Orca Cloud holds, yours and your team's.
 */
export function AgentApiKeysCloudDescription(): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {t(
        'settings.agentApiKeys.descriptionCloudPart',
        'Keys for this computer and your SSH and paired hosts, and below, the keys Orca Cloud gives agents in cloud workspaces.'
      )}
    </>
  )
}
