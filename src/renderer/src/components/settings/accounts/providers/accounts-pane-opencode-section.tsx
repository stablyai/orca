import { useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { getAccountsOpencodeSearchEntries } from '../accounts-search'
import { translate } from '../../../../i18n/i18n'
import { useTranslate, type Translate } from '../../../../i18n/use-translate'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { OpenCodeGoIcon } from '../../../status-bar/accounts/provider-icons'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
import { DebouncedSettingsTextInput } from '../../form-controls/DebouncedSettingsTextInput'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { OpenCodeGoCredentials } from '../usage/accounts-pane-opencode-credentials'
import { getCredentialSaveRefusal } from '../usage/opencode-credential-save-state'

export function renderOpenCodeAccountsSection(
  model: AccountsPaneSectionModel,
  t: Translate = translate
): React.JSX.Element {
  const {
    recordFeatureInteraction,
    recordOpenCodeSettingEdit,
    settings,
    updateSettings,
    updateSettingsOrThrow
  } = model
  return (
    <AccountProvider
      key="opencode-go"
      id="accounts-opencode-go"
      usageOnly
      name="OpenCode Go"
      limits={model.openCodeUsage}
      configured={Boolean(settings.opencodeSessionCookie || model.openCodeConfigured)}
      title={
        <span className="flex items-center gap-2">
          <OpenCodeGoIcon size={16} />
          {t('auto.components.settings.AccountsPane.4ac10b4d08', 'OpenCode Go')}
        </span>
      }
      description={t(
        'auto.components.settings.AccountsPane.ea631977b5',
        'Configure OpenCode Go provider settings.'
      )}
    >
      <OpenCodeGoCredentials onSaved={() => recordOpenCodeSettingEdit('apiKey')} />

      <SearchableSetting
        title={t('auto.components.settings.AccountsPane.4d274a02f0', 'OpenCode Go session cookie')}
        description={t(
          'auto.components.settings.AccountsPane.0335bd31d5',
          'Paste the full opencode.ai Cookie header, including __Host-console_session, for rate limit fetching.'
        )}
        keywords={getAccountsOpencodeSearchEntries()[0]?.keywords}
        className="space-y-2 py-3"
      >
        <OpenCodeSessionCookieField
          value={settings.opencodeSessionCookie}
          onEdit={() => recordOpenCodeSettingEdit('cookie')}
          onClear={() => {
            recordFeatureInteraction('usage-tracking')
            updateSettings({ opencodeSessionCookie: '' })
          }}
          saveCookie={async (opencodeSessionCookie) => {
            await updateSettingsOrThrow({ opencodeSessionCookie })
          }}
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.AccountsPane.109431f707', 'OpenCode Go workspace ID')}
        description={t(
          'auto.components.settings.AccountsPane.d70a5287a4',
          'Optional workspace ID override if the automatic lookup fails.'
        )}
        keywords={getAccountsOpencodeSearchEntries()[1]?.keywords}
        className="space-y-2 py-3"
      >
        <Label>
          {t('auto.components.settings.AccountsPane.dbdb0b0bd8', 'Workspace ID override')}
        </Label>
        <div className="flex gap-2">
          <DebouncedSettingsTextInput
            type="text"
            value={settings.opencodeWorkspaceId}
            onEdit={() => recordOpenCodeSettingEdit('workspaceId')}
            commit={(opencodeWorkspaceId) => updateSettings({ opencodeWorkspaceId })}
            placeholder={t(
              'auto.components.settings.AccountsPane.a122332371',
              'wrk_… (leave blank for automatic lookup)'
            )}
            spellCheck={false}
            className="flex-1 text-xs"
          />
          {settings.opencodeWorkspaceId && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                recordFeatureInteraction('usage-tracking')
                updateSettings({ opencodeWorkspaceId: '' })
              }}
              className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
            >
              {t('auto.components.settings.AccountsPane.b398b834c9', 'Clear')}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.AccountsPane.51c9104e13',
            'Find this in the URL after logging into opencode.ai (e.g.'
          )}{' '}
          <code className="text-xs">
            {t(
              'auto.components.settings.AccountsPane.ae3b21eb6c',
              'opencode.ai/workspace/wrk_…/go'
            )}
          </code>
          ).
        </p>
      </SearchableSetting>
    </AccountProvider>
  )
}

// Owns the refusal state the render-function parent cannot: a refused cookie save must
// explain itself beside the input instead of leaving the draft looking saved.
function OpenCodeSessionCookieField({
  value,
  onEdit,
  onClear,
  saveCookie
}: {
  value: string
  onEdit: () => void
  onClear: () => void
  saveCookie: (opencodeSessionCookie: string) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [refusal, setRefusal] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const attemptedRef = useRef<string | null>(null)
  // The live cookie from before the attempt, so Cancel can discard the pending
  // replacement in storage instead of merely dismissing the warning.
  const attemptedFromRef = useRef<string | null>(null)
  // Bumped on edit/Clear so a late completion of a discarded save cannot restore it.
  const attemptRef = useRef(0)

  const commitCookie = async (
    opencodeSessionCookie: string,
    restoreTo: string = value
  ): Promise<void> => {
    const attempt = ++attemptRef.current
    attemptedFromRef.current = restoreTo
    setBusy(true)
    try {
      await saveCookie(opencodeSessionCookie)
      if (attempt !== attemptRef.current) {
        return
      }
      attemptedRef.current = null
      attemptedFromRef.current = null
      setRefusal(null)
    } catch (error) {
      if (attempt !== attemptRef.current) {
        return
      }
      // Keep the attempted draft available for Retry once sealing is available again.
      attemptedRef.current = opencodeSessionCookie
      setRefusal(
        getCredentialSaveRefusal(error) ?? (error instanceof Error ? error.message : String(error))
      )
    } finally {
      if (attempt === attemptRef.current) {
        setBusy(false)
      }
    }
  }

  return (
    <>
      <Label>
        {t('auto.components.settings.AccountsPane.67e3c33670', 'OpenCode Go session cookie')}
      </Label>
      <div className="flex gap-2">
        <DebouncedSettingsTextInput
          type="password"
          value={value}
          onEdit={() => {
            attemptRef.current += 1
            attemptedRef.current = null
            attemptedFromRef.current = null
            setRefusal(null)
            onEdit()
          }}
          commit={(opencodeSessionCookie) => void commitCookie(opencodeSessionCookie)}
          placeholder={t(
            'auto.components.settings.AccountsPane.37b4b4a3f7',
            'auth=…; __Host-console_session=…'
          )}
          spellCheck={false}
          className="flex-1 text-xs"
        />
        {value && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              attemptRef.current += 1
              setRefusal(null)
              attemptedRef.current = null
              attemptedFromRef.current = null
              onClear()
            }}
            className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.AccountsPane.b398b834c9', 'Clear')}
          </Button>
        )}
      </div>
      {refusal ? (
        <div
          role="alert"
          className="mt-2 flex items-start gap-2.5 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-text"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-xs leading-snug">{refusal}</p>
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={busy || attemptedRef.current === null}
                onClick={() => {
                  if (attemptedRef.current !== null) {
                    void commitCookie(attemptedRef.current, attemptedFromRef.current ?? value)
                  }
                }}
              >
                {t('auto.components.settings.AccountsPane.opencodeGo.apiKey.retry', 'Retry')}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  attemptRef.current += 1
                  const restore = attemptedFromRef.current
                  const attempted = attemptedRef.current
                  setRefusal(null)
                  attemptedRef.current = null
                  attemptedFromRef.current = null
                  // Discard the pending replacement in storage, not just the warning:
                  // restore the cookie that was live before the rejected attempt.
                  if (attempted !== null && restore !== null && restore !== attempted) {
                    void commitCookie(restore, restore)
                  }
                }}
              >
                {t('auto.components.settings.AccountsPane.opencodeGo.apiKey.cancel', 'Cancel')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.AccountsPane.62ab430f94',
          "Paste the full Cookie header from your browser's DevTools → Network → any opencode.ai request, including __Host-console_session (e.g."
        )}{' '}
        <code className="text-xs">
          {t(
            'auto.components.settings.AccountsPane.37b4b4a3f7',
            'auth=…; __Host-console_session=…'
          )}
        </code>
        {t(
          'auto.components.settings.AccountsPane.d5267cce63',
          '). The auth cookie still covers workspace discovery; auth alone is not enough for usage. OpenCode Go auth is web-based and shared across Windows and WSL terminals.'
        )}
      </p>
    </>
  )
}
