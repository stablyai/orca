import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'

export type JiraInstanceType = 'cloud' | 'server'
export type ServerAuthMethod = 'pat' | 'basic'

export function JiraConnectModes({
  instanceType,
  serverAuthMethod,
  connecting,
  onInstanceType,
  onServerAuthMethod
}: {
  instanceType: JiraInstanceType
  serverAuthMethod: ServerAuthMethod
  connecting: boolean
  onInstanceType: (value: JiraInstanceType) => void
  onServerAuthMethod: (value: ServerAuthMethod) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isServer = instanceType === 'server'
  return (
    <>
      <ToggleGroup
        type="single"
        variant="outline"
        value={instanceType}
        disabled={connecting}
        onValueChange={(value) => {
          if (!value || connecting) {
            return
          }
          onInstanceType(value === 'server' ? 'server' : 'cloud')
        }}
        aria-label={t('auto.components.jira.connect.dialog.b67e919bd5', 'Jira instance type')}
      >
        <ToggleGroupItem value="cloud" className="h-8 px-3 text-xs">
          {t('auto.components.jira.connect.dialog.17787d6e4b', 'Atlassian Cloud')}
        </ToggleGroupItem>
        <ToggleGroupItem value="server" className="h-8 px-3 text-xs">
          {t('auto.components.jira.connect.dialog.bc7a831773', 'Self-hosted')}
        </ToggleGroupItem>
      </ToggleGroup>
      {isServer ? (
        <ToggleGroup
          type="single"
          variant="outline"
          value={serverAuthMethod}
          disabled={connecting}
          onValueChange={(value) => {
            if (!value || connecting) {
              return
            }
            onServerAuthMethod(value === 'basic' ? 'basic' : 'pat')
          }}
          aria-label={t(
            'auto.components.jira.connect.dialog.f49708c369',
            'Jira authentication method'
          )}
        >
          <ToggleGroupItem value="pat" className="h-8 px-3 text-xs">
            {t('auto.components.jira.connect.dialog.730d973bae', 'Personal access token')}
          </ToggleGroupItem>
          <ToggleGroupItem value="basic" className="h-8 px-3 text-xs">
            {t('auto.components.jira.connect.dialog.84a810dd0e', 'Username & password')}
          </ToggleGroupItem>
        </ToggleGroup>
      ) : null}
    </>
  )
}
