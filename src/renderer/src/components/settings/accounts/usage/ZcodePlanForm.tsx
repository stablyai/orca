import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import type { ZcodePlanSite } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { zcodePlanSiteLabel } from './zcode-plan-usage-windows'
import { zcodePlanKeyDescription, type UsageCredentialHost } from './usage-credential-host'

export function ZcodePlanForm(props: {
  mode: 'add' | 'edit'
  idPrefix: string
  initialLabel: string
  initialSite: ZcodePlanSite
  defaultLabelPlaceholder: string
  busy: boolean
  disabled: boolean
  labelDisabled: boolean
  siteDisabled: boolean
  /** Older hosts commit site and key as separate writes, so they must not be saved together. */
  separateSiteAndKey?: boolean
  host: UsageCredentialHost
  hostNamed?: boolean
  onSubmit: (values: { label: string; site: ZcodePlanSite; apiKey?: string }) => Promise<boolean>
  onCancel?: () => void
  onDraftChange: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [label, setLabel] = useState(props.initialLabel)
  const [site, setSite] = useState(props.initialSite)
  const [key, setKey] = useState('')
  const needsKey =
    props.mode === 'add' ||
    (!props.separateSiteAndKey && (props.labelDisabled || site !== props.initialSite))
  const blocked = props.busy || props.disabled
  const saveDisabled = blocked || (needsKey && !key.trim())
  return (
    <form
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault()
        if (saveDisabled) {
          return
        }
        if (await props.onSubmit({ label: label.trim(), site, apiKey: key.trim() || undefined })) {
          setKey('')
          setLabel('')
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        {!props.labelDisabled && (
          <Input
            className="min-w-32 flex-1"
            aria-label={t('glm.plan.name', 'Plan name')}
            placeholder={props.defaultLabelPlaceholder}
            maxLength={80}
            value={label}
            disabled={blocked}
            onChange={(event) => {
              setLabel(event.target.value)
              props.onDraftChange()
            }}
          />
        )}
        <Select
          value={site}
          disabled={blocked || props.siteDisabled}
          onValueChange={(value) => {
            if (value === 'bigmodel' || value === 'zai') {
              setSite(value)
              props.onDraftChange()
            }
          }}
        >
          <SelectTrigger aria-label={t('glm.plan.site', 'Plan site')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(['zai', 'bigmodel'] as const).map((value) => (
              <SelectItem key={value} value={value}>
                {zcodePlanSiteLabel(value, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Input
        id={`${props.idPrefix}-key`}
        type="password"
        autoComplete="off"
        aria-label={t('auto.components.settings.ZcodePlanAccountsSection.keyTitle', 'API key')}
        placeholder={
          needsKey
            ? t(
                'auto.components.settings.ZcodePlanAccountsSection.keyPlaceholder',
                'Paste your GLM Coding Plan API key'
              )
            : t('glm.plan.keepKey', 'Leave blank to keep the saved API key')
        }
        required={needsKey}
        disabled={blocked}
        value={key}
        onChange={(event) => {
          setKey(event.target.value)
          props.onDraftChange()
        }}
      />
      <p className="text-xs text-muted-foreground">
        {zcodePlanKeyDescription(props.host, t, props.hostNamed ?? true)}{' '}
        {t(
          'auto.components.settings.ZcodePlanAccountsSection.keyHelp',
          'Use your coding tool’s plan key. Changing sites changes where Orca sends it.'
        )}
      </p>
      <div className="flex items-center gap-2">
        <Button size="xs" type="submit" disabled={saveDisabled}>
          {props.hostNamed && props.host.label
            ? t('glm.plan.saveRemote', 'Save on {{host}}', { host: props.host.label })
            : t('glm.plan.save', 'Save plan')}
        </Button>
        {props.onCancel && (
          <Button
            size="xs"
            type="button"
            variant="ghost"
            disabled={props.busy}
            onClick={props.onCancel}
          >
            {t('glm.plan.cancel', 'Cancel')}
          </Button>
        )}
      </div>
    </form>
  )
}
