import { ServerCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { getLinearHostTarget } from '@/runtime/linear/linear-host-scope'
import {
  getLocalExecutionHostLabel,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type LinearExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectOption
} from '@/components/settings/form-controls/SettingsSearchableSelect'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store/index'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'
import { useTranslate } from '@/i18n/use-translate'

export function LinearHostScopeRow({
  target,
  environments,
  onChangeHost
}: {
  target: ReturnType<typeof getLinearHostTarget>
  environments: readonly { id: string; name: string }[]
  onChangeHost: (nextHostId: LinearExecutionHostId | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const subordinateRowClass = useIntegrationSubordinateRowClass('text-xs')

  const isWebClient = isPairedWebClientWindow()
  const localLabel = isWebClient
    ? t('taskProviders.linear.pairedServerHostLabel', 'Paired server')
    : translateLocalExecutionHostLabel(getLocalExecutionHostLabel())
  const selectedEnvironmentId = target.kind === 'environment' ? target.environmentId : null
  const selectedEnvironment = selectedEnvironmentId
    ? environments.find((env) => env.id === selectedEnvironmentId)
    : undefined
  const scopeLabel = selectedEnvironmentId
    ? selectedEnvironment?.name?.trim()
      ? t(
          'auto.components.settings.providerAccountScope.remoteServer',
          'Remote server: {{value0}}',
          {
            value0: selectedEnvironment.name.trim()
          }
        )
      : t('auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed', 'Remote server')
    : localLabel

  const showPicker = !isWebClient && (environments.length > 0 || selectedEnvironmentId !== null)
  const selectedValue = selectedEnvironmentId
    ? toRuntimeExecutionHostId(selectedEnvironmentId)
    : 'local'

  const options: SettingsSearchableSelectOption[] = [
    { value: 'local', label: localLabel },
    ...environments.map((env) => ({
      value: toRuntimeExecutionHostId(env.id),
      label: env.name,
      keywords: [env.id]
    }))
  ]
  if (selectedEnvironmentId && !selectedEnvironment) {
    options.push({
      value: selectedValue,
      label: t(
        'auto.components.settings.SettingsHostScopePicker.unavailable',
        '{{value0}} (unavailable)',
        { value0: selectedEnvironmentId }
      ),
      keywords: [selectedEnvironmentId],
      disabled: true
    })
  }

  const description = isWebClient
    ? t(
        'taskProviders.linear.pairedServerHostScopeDescription',
        'Credentials and issue requests for Linear run on the paired Orca server.'
      )
    : selectedEnvironmentId
      ? t(
          'taskProviders.linear.remoteHostScopeDescription',
          'Credentials and issue requests for Linear run on this remote server. Choose this desktop client to keep Linear local.'
        )
      : showPicker
        ? t(
            'taskProviders.linear.localHostScopePickerDescription',
            'Credentials and issue requests for Linear run on this desktop client. Choose a remote server to run Linear there instead.'
          )
        : t(
            'taskProviders.linear.localHostScopeDescription',
            'Credentials and issue requests for Linear run on this desktop client.'
          )

  const openHostsSettings = (): void => {
    openSettingsPage()
    openSettingsTarget({ pane: 'servers', repoId: null, sectionId: 'default-runtime' })
  }

  return (
    <div className={subordinateRowClass}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[min(14rem,100%)] flex-1">
          <span className="font-medium text-foreground">
            {t(
              'auto.components.settings.ProviderHostScopeControl.scope_label',
              '{{value0}}: {{value1}}',
              {
                value0: t(
                  'auto.components.settings.task.tracker.integration.cards.account_scope_prefix',
                  'Account scope'
                ),
                value1: scopeLabel
              }
            )}
          </span>
          <div className="mt-0.5 text-muted-foreground">{description}</div>
        </div>
        {showPicker ? (
          <div className="shrink-0">
            <SettingsSearchableSelect
              compact
              ariaLabel={t('taskProviders.linear.hostScopeSelectLabel', 'Linear host')}
              value={selectedValue}
              groups={[{ key: 'linear-hosts', options }]}
              searchPlaceholder={t(
                'auto.components.settings.SettingsSearchableSelect.searchHosts',
                'Search hosts…'
              )}
              onValueChange={(next) => {
                const parsed = parseExecutionHostId(next)
                onChangeHost(parsed?.kind === 'runtime' ? parsed.id : null)
              }}
            />
          </div>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={openHostsSettings}
          >
            <ServerCog className="size-3.5" />
            {t(
              'auto.components.settings.ProviderHostScopeControl.change_host',
              'Open Remote Servers'
            )}
          </Button>
        )}
      </div>
    </div>
  )
}
