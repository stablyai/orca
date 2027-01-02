import { useState } from 'react'
import { Plus } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { UnsealedCredentialNotice } from '../../../provider-accounts/UnsealedCredentialNotice'
import {
  usageCredentialAccessNotice,
  type UsageCredentialHost
} from '../usage/usage-credential-host'
import { ACCOUNTS_ENDPOINT_PROFILES_SECTION_ID } from '../accounts-endpoint-profiles-search'
import { EndpointProfileAddForm } from './EndpointProfileAddForm'
import { EndpointProfileRow } from './EndpointProfileRow'
import { useEndpointProfiles } from './use-endpoint-profiles'

export function EndpointProfilesSection({
  host
}: {
  host: UsageCredentialHost
}): React.JSX.Element {
  const t = useTranslate()
  const profiles = useEndpointProfiles(host.owner)
  const [adding, setAdding] = useState(false)
  const webClient = isWebClientLocation()
  const { state, access } = profiles
  const editable =
    !webClient && access === 'ready' && state !== null && state.unreadable !== 'sealed-elsewhere'
  const accessNotice = usageCredentialAccessNotice(host, access, t)
  const unavailable = webClient || state?.detailsUnavailable === true

  return (
    <div id={ACCOUNTS_ENDPOINT_PROFILES_SECTION_ID} className="scroll-mt-6">
      <SettingsGroup
        title={t('accounts.endpointProfiles.title', 'Endpoint profiles')}
        description={t(
          'accounts.endpointProfiles.description',
          'Save an OpenAI-compatible or Anthropic-compatible endpoint and API key, and test that it responds. Keys stay on the computer running Orca.'
        )}
        action={
          <Button
            variant="outline"
            size="xs"
            disabled={!editable || adding}
            onClick={() => setAdding(true)}
          >
            <Plus className="size-3" />
            {t('accounts.endpointProfiles.add', 'Add profile')}
          </Button>
        }
      >
        {profiles.loadFailed ? (
          <SearchableSetting forceVisible title="" className="py-3">
            <div className="flex items-center gap-2">
              <p role="alert" className="text-xs text-destructive">
                {t('accounts.endpointProfiles.loadFailed', 'Could not load endpoint profiles.')}
              </p>
              <Button variant="outline" size="xs" onClick={profiles.retryLoad}>
                {t('accounts.endpointProfiles.retry', 'Retry')}
              </Button>
            </div>
          </SearchableSetting>
        ) : null}
        {accessNotice || unavailable || state?.unreadable ? (
          <SearchableSetting forceVisible title="" className="py-3">
            <p className="text-xs text-muted-foreground">
              {accessNotice ??
                (unavailable
                  ? t(
                      'accounts.endpointProfiles.hostOnly',
                      'Change endpoint profiles in the desktop app on the computer running Orca.'
                    )
                  : state?.unreadable === 'sealed-elsewhere'
                    ? t(
                        'accounts.endpointProfiles.sealedElsewhere',
                        'Saved by another Orca app on this computer, which this one cannot read.'
                      )
                    : t(
                        'accounts.endpointProfiles.unreadable',
                        'Orca cannot read the saved profiles.'
                      ))}
            </p>
          </SearchableSetting>
        ) : null}
        {state?.protection === 'plaintext' ? (
          <SearchableSetting forceVisible title="" className="py-3">
            <UnsealedCredentialNotice
              protection={state.protection}
              credentialName={t('accounts.endpointProfiles.title', 'Endpoint profiles')}
            />
          </SearchableSetting>
        ) : null}
        {state?.profiles.map((profile) => (
          <EndpointProfileRow
            key={profile.id}
            profile={profile}
            busy={profiles.busyId === profile.id}
            editable={editable && (profiles.busyId === null || profiles.busyId === profile.id)}
            testResult={profiles.testResults[profile.id]}
            active={state.active}
            onSelect={(agent, id) => void profiles.select({ agent, id })}
            onUpdate={profiles.update}
            onTest={() => void profiles.test(profile.id)}
            onRemove={() => void profiles.remove(profile.id)}
          />
        ))}
        {state?.profiles.length === 0 && !adding && !unavailable && editable ? (
          <SearchableSetting forceVisible title="" className="py-3">
            <p className="text-xs text-muted-foreground">
              {t(
                'accounts.endpointProfiles.empty',
                'No endpoint profiles yet. Add one to save its endpoint and key.'
              )}
            </p>
          </SearchableSetting>
        ) : null}
        {adding ? (
          <SearchableSetting forceVisible title="">
            <EndpointProfileAddForm
              hostLabel={host.label}
              busy={profiles.busyId !== null}
              onAdd={profiles.add}
              onCancel={() => setAdding(false)}
            />
          </SearchableSetting>
        ) : null}
      </SettingsGroup>
    </div>
  )
}
