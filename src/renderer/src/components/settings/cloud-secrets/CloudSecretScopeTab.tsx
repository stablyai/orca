// One scope's tab in Cloud secrets. Personal and Team hide agents' model keys, which Settings › Agent API
// keys lists as its Orca Cloud part (one page per resource); a line says where they went.
import { Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { CloudSecretScope } from '../../../../../shared/cloud-secrets/cloud-secrets-wire'
import { CloudSecretList, type CloudSecretPeople } from './CloudSecretList'
import { filterCloudSecretList, isCloudAgentKey } from './cloud-agent-key-names'
import { useCloudSecretList, type CloudSecretsApi } from './use-cloud-secrets'

export function ReadOnlyNotice({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground">
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <p>{text}</p>
    </div>
  )
}

export function ScopeTab({
  api,
  scope,
  repo,
  canWrite,
  people,
  readOnlyNotice,
  description,
  emptyTitle,
  emptyDetail,
  onSetUpAgent,
  emptyAction,
  withoutAgentKeys = false
}: {
  api: CloudSecretsApi
  scope: CloudSecretScope
  repo: string | null
  canWrite: boolean
  people: CloudSecretPeople
  readOnlyNotice: string | null
  description: string
  emptyTitle: string
  emptyDetail: string
  onSetUpAgent?: () => void
  emptyAction?: React.ReactNode
  /** Agents' model keys are listed with Agent API keys; this tab shows only variables. */
  withoutAgentKeys?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const loaded = useCloudSecretList(api, scope, repo)
  const model = withoutAgentKeys
    ? filterCloudSecretList(loaded, (secret) => !isCloudAgentKey(secret))
    : loaded
  return (
    <div className="space-y-3">
      {!canWrite && readOnlyNotice ? <ReadOnlyNotice text={readOnlyNotice} /> : null}
      {withoutAgentKeys ? (
        <ReadOnlyNotice
          text={t(
            'cloudSecrets.agentKeysMoved',
            'Agent model keys (Anthropic, OpenAI and others) are in Settings → Agent API keys, under Orca Cloud.'
          )}
        />
      ) : null}
      <CloudSecretList
        // A different repo is a different list: drop any half-typed form with it.
        key={`${scope}:${repo ?? ''}`}
        model={model}
        canWrite={canWrite}
        people={people}
        emptyTitle={emptyTitle}
        emptyDetail={emptyDetail}
        description={description}
        emptyAction={emptyAction}
        onSetUpAgent={onSetUpAgent}
      />
    </div>
  )
}
