import { useState } from 'react'
import { toast } from 'sonner'
import { useInlineSuccess } from '@/hooks/use-inline-success'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import {
  normalizeDshGatewayBaseUrl,
  normalizeDshLocalGateway,
  type DshLocalGateway
} from '../../../../../../shared/settings/dsh-local-gateway'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { useFieldError, useSubmitAttempt } from '../../../ui/field-error'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { getDshLocalGatewaySearchEntry } from '../agents-search'

const EMPTY_GATEWAY: DshLocalGateway = {
  enabled: false,
  baseUrl: '',
  model: '',
  api: 'openai-completions'
}

export function DshLocalGatewaySetting({
  expanded,
  gateway
}: {
  expanded: boolean
  gateway?: DshLocalGateway
}): React.JSX.Element | null {
  const t = useTranslate()
  const entry = getDshLocalGatewaySearchEntry()
  const [draft, setDraft] = useState<DshLocalGateway | null>(null)
  const [pending, setPending] = useState(false)
  const saved = useInlineSuccess()
  if (!expanded) {
    return null
  }
  const current = draft ?? gateway ?? EMPTY_GATEWAY
  const edit = (change: Partial<DshLocalGateway>): void => {
    saved.clear()
    setDraft({ ...current, ...change })
  }

  const persist = async (next: DshLocalGateway): Promise<void> => {
    setPending(true)
    saved.clear()
    try {
      await appStoreActions.updateSettingsOrThrow({ dshLocalGateway: next })
      setDraft(null)
      saved.confirm(t('auto.components.settings.DeepSeekAccountsSection.saved', 'Saved'))
    } catch (error) {
      toast.error(
        t(
          'auto.components.settings.DeepSeekAccountsSection.gatewaySaveFailed',
          'Could not save gateway settings.'
        ),
        { description: readIpcErrorMessage(error) }
      )
    }
    setPending(false)
  }

  const toggle = (enabled: boolean): void => {
    if (enabled) {
      edit({ enabled })
    } else if (gateway?.enabled) {
      void persist({ ...gateway, enabled })
    } else {
      setDraft(null)
    }
  }

  return (
    <div>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={current.enabled}
        onChange={toggle}
        disabled={pending}
        labelAccessory={
          draft && (
            <Badge variant="outline">
              {t('auto.components.settings.DeepSeekAccountsSection.notSaved', 'Not saved')}
            </Badge>
          )
        }
      />
      {current.enabled && (
        <GatewayForm
          current={current}
          enabled={gateway?.enabled === true}
          edit={edit}
          pending={pending}
          onSave={draft ? persist : undefined}
        />
      )}
      {saved.statusRegion}
    </div>
  )
}

function GatewayForm({
  current,
  enabled,
  edit,
  pending,
  onSave
}: {
  current: DshLocalGateway
  enabled: boolean
  edit: (change: Partial<DshLocalGateway>) => void
  pending: boolean
  onSave?: (gateway: DshLocalGateway) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [attempted, setAttempted] = useSubmitAttempt()
  const validUrl = normalizeDshGatewayBaseUrl(current.baseUrl)
  const normalized = normalizeDshLocalGateway(current)
  const urlError = useFieldError(
    attempted &&
      !validUrl &&
      t(
        'auto.components.settings.DeepSeekAccountsSection.gatewayUrlError',
        'Use an HTTP or HTTPS URL on localhost, 127.0.0.1 or [::1] without credentials, a query or a fragment.'
      )
  )
  const modelError = useFieldError(
    attempted &&
      (!current.model.trim() || (Boolean(validUrl) && !normalized)) &&
      t(
        'auto.components.settings.DeepSeekAccountsSection.gatewayModelError',
        'Enter a model ID without spaces or template expressions.'
      )
  )

  return (
    <form
      className="space-y-3 pb-3"
      onSubmit={(event) => {
        event.preventDefault()
        setAttempted(true)
        if (normalized && onSave && !pending) {
          void onSave(normalized)
        }
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="dsh-gateway-url">
          {t('auto.components.settings.DeepSeekAccountsSection.gatewayBaseUrl', 'Base URL')}
        </Label>
        <Input
          id="dsh-gateway-url"
          variant="code"
          density="compact"
          {...urlError.props}
          value={current.baseUrl}
          onChange={(event) => edit({ baseUrl: event.target.value })}
          placeholder={t(
            'auto.components.settings.DeepSeekAccountsSection.gatewayUrlExample',
            'http://127.0.0.1:8080/v1'
          )}
          spellCheck={false}
          disabled={pending}
        />
        {urlError.hint}
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 grow basis-48 space-y-2">
          <Label htmlFor="dsh-gateway-model">
            {t('auto.components.settings.DeepSeekAccountsSection.gatewayModel', 'Model ID')}
          </Label>
          <Input
            id="dsh-gateway-model"
            variant="code"
            density="compact"
            {...modelError.props}
            value={current.model}
            onChange={(event) => edit({ model: event.target.value })}
            placeholder={t(
              'auto.components.settings.DeepSeekAccountsSection.gatewayModelExample',
              'deepseek-v4-flash'
            )}
            spellCheck={false}
            disabled={pending}
          />
          {modelError.hint}
        </div>
        <div className="min-w-0 grow basis-52 space-y-2">
          <Label htmlFor="dsh-gateway-api">
            {t('auto.components.settings.DeepSeekAccountsSection.gatewayProtocol', 'API protocol')}
          </Label>
          <Select
            value={current.api}
            onValueChange={(api) => {
              if (api === 'openai-completions' || api === 'openai-responses') {
                edit({ api })
              }
            }}
            disabled={pending}
          >
            <SelectTrigger id="dsh-gateway-api" size="xs" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="openai-completions">
                {t(
                  'auto.components.settings.DeepSeekAccountsSection.gatewayCompletions',
                  'OpenAI Chat Completions'
                )}
              </SelectItem>
              <SelectItem value="openai-responses">
                {t(
                  'auto.components.settings.DeepSeekAccountsSection.gatewayResponses',
                  'OpenAI Responses'
                )}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 grow basis-48 text-xs text-muted-foreground wrap-anywhere">
          {t(
            'auto.components.settings.DeepSeekAccountsSection.gatewayKeyHelp',
            'Orca checks gateways without a key automatically. If your gateway requires a key, set ORCA_DSH_GATEWAY_API_KEY in the environment. Each manual refresh sends the key once, after you confirm the address.'
          )}
        </p>
        <Button type="submit" size="xs" disabled={pending || !onSave}>
          {enabled
            ? t('auto.components.settings.DeepSeekAccountsSection.save', 'Save')
            : t(
                'auto.components.settings.DeepSeekAccountsSection.gatewayEnable',
                'Save and enable'
              )}
        </Button>
      </div>
    </form>
  )
}
