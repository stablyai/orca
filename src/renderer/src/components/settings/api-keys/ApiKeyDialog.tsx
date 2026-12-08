import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { ApiKeyEditResult, ApiKeyEntry } from '../../../../../shared/api-keys/api-keys-types'
import { apiKeyUsesToday } from '../../../../../shared/api-keys/api-key-use-limits'
import type { BrowserPasswordAgentAccess } from '../../../../../shared/browser/passwords/browser-password-agent-access'
import { BrowserPasswordAgentAccessField } from '../browser/passwords/BrowserPasswordAgentAccessField'
import { ApiKeyAuditList } from './ApiKeyAuditList'
import { apiKeyDraftOf, apiKeyFieldsOf, type ApiKeyDraft } from './api-key-draft'
import { ApiKeyUseLimitsField } from './ApiKeyUseLimitsField'
import { VaultScopeSelector } from '../secrets-vault/VaultScopeSelector'

/**
 * Runs `save` and gives its result, or null when it threw (the IPC rejected), with `busy` on until it
 * ends either way. Kept outside the component because the React Compiler cannot compile a try/finally.
 */
async function saveWhileBusy(
  busy: (on: boolean) => void,
  save: () => Promise<ApiKeyEditResult>
): Promise<ApiKeyEditResult | null> {
  busy(true)
  try {
    return await save()
  } catch {
    return null
  } finally {
    busy(false)
  }
}

/** Add a key, or edit one: an empty value box keeps the saved key. */
export function ApiKeyDialog({
  entry,
  onDone
}: {
  entry: ApiKeyEntry | null
  onDone: (saved: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(() => apiKeyDraftOf(entry))
  // Dated when the dialog opens, like the list's "used ... ago".
  const [usedToday] = useState(() => (entry ? apiKeyUsesToday(entry.usage, Date.now()) : null))
  const [access, setAccess] = useState<BrowserPasswordAgentAccess>(
    entry?.agentAccess ?? { mode: 'ask' }
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const set =
    <K extends keyof ApiKeyDraft>(key: K) =>
    (value: ApiKeyDraft[K]): void =>
      setDraft((current) => ({ ...current, [key]: value }))

  const failureText = (result: Exclude<ApiKeyEditResult, { ok: true }>): string => {
    switch (result.reason) {
      case 'auth-failed':
        return t('settings.apiKeys.form.authFailed', 'Not saved: Orca could not confirm it is you.')
      case 'not-found':
        return t('settings.apiKeys.form.notFound', 'This key was deleted.')
      case 'duplicate':
      case 'invalid':
      case 'unavailable':
        return result.message
    }
  }

  const submit = async (): Promise<void> => {
    setError(null)
    const fields = apiKeyFieldsOf(draft, access)
    const note = draft.note.trim() ? { note: draft.note } : {}
    const result = await saveWhileBusy(setSaving, () =>
      entry
        ? window.api.apiKeys.update({
            ...fields,
            id: entry.id,
            ...(draft.value ? { value: draft.value } : {}),
            ...note
          })
        : window.api.apiKeys.add({
            ...fields,
            value: draft.value,
            ...note
          })
    )
    if (result === null) {
      setError(t('settings.apiKeys.form.saveFailed', 'Could not save this key.'))
      return
    }
    if (result.ok) {
      onDone(true)
      return
    }
    setError(failureText(result))
  }

  const canSave = Boolean(
    draft.name.trim() && draft.service.trim() && draft.hosts.trim() && (entry || draft.value)
  )

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        // Gate Enter too because it submits past disabled buttons.
        if (canSave && !saving) {
          void submit()
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {entry
            ? t('settings.apiKeys.form.editTitle', 'Edit API key')
            : t('settings.apiKeys.form.addTitle', 'Add API key')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'settings.apiKeys.form.description',
            'Agents call the API through Orca with this key and never see it. Orca sends it only to the hosts listed here.'
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="scrollbar-sleek max-h-[60vh] space-y-4 overflow-y-auto pr-1">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="api-key-name">{t('settings.apiKeys.form.name', 'Name')}</Label>
            <Input
              id="api-key-name"
              value={draft.name}
              placeholder={t('settings.apiKeys.form.namePlaceholder', 'OPENWEATHER_KEY')}
              autoFocus={!entry}
              autoComplete="off"
              onChange={(event) => set('name')(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="api-key-service">{t('settings.apiKeys.form.service', 'Service')}</Label>
            <Input
              id="api-key-service"
              value={draft.service}
              placeholder={t('settings.apiKeys.form.servicePlaceholder', 'OpenWeather')}
              autoComplete="off"
              onChange={(event) => set('service')(event.target.value)}
            />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="api-key-value">{t('settings.apiKeys.form.value', 'Key')}</Label>
          <Input
            id="api-key-value"
            type="password"
            value={draft.value}
            autoComplete="new-password"
            placeholder={
              entry ? t('settings.apiKeys.form.valueKeep', 'Leave empty to keep the saved key') : ''
            }
            onChange={(event) => set('value')(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="api-key-hosts">{t('settings.apiKeys.form.hosts', 'Hosts')}</Label>
          <Textarea
            id="api-key-hosts"
            value={draft.hosts}
            placeholder={t('settings.apiKeys.form.hostsPlaceholder', 'api.openweathermap.org')}
            rows={2}
            onChange={(event) => set('hosts')(event.target.value)}
          />
          <p className="text-2xs text-muted-foreground">
            {t(
              'settings.apiKeys.form.hostsHint',
              'Exact host names, one per line, with a port if needed. Orca sends the key over https to these hosts only.'
            )}
          </p>
        </div>
        <div className="space-y-2">
          <Label>{t('settings.apiKeys.form.attach', 'Send the key as')}</Label>
          <RadioGroup
            value={draft.attachKind}
            onValueChange={(kind) => set('attachKind')(kind === 'query' ? 'query' : 'header')}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem id="api-key-attach-header" value="header" />
              <Label htmlFor="api-key-attach-header" variant="control">
                {t('settings.apiKeys.form.attachHeader', 'A header')}
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="api-key-attach-query" value="query" />
              <Label htmlFor="api-key-attach-query" variant="control">
                {t('settings.apiKeys.form.attachQuery', 'A query parameter')}
              </Label>
            </div>
          </RadioGroup>
          {draft.attachKind === 'header' ? (
            <div className="ml-6 grid grid-cols-2 gap-3">
              <Input
                aria-label={t('settings.apiKeys.form.header', 'Header name')}
                value={draft.header}
                placeholder={t('settings.apiKeys.form.headerPlaceholder', 'Authorization')}
                onChange={(event) => set('header')(event.target.value)}
              />
              <Input
                aria-label={t('settings.apiKeys.form.prefix', 'Before the key')}
                value={draft.prefix}
                placeholder={t('settings.apiKeys.form.prefixPlaceholder', 'Bearer ')}
                onChange={(event) => set('prefix')(event.target.value)}
              />
            </div>
          ) : (
            <div className="ml-6">
              <Input
                aria-label={t('settings.apiKeys.form.param', 'Parameter name')}
                value={draft.param}
                placeholder={t('settings.apiKeys.form.paramPlaceholder', 'appid')}
                onChange={(event) => set('param')(event.target.value)}
              />
            </div>
          )}
        </div>
        <VaultScopeSelector
          value={draft.scope}
          onChange={(scope) => setDraft((now) => ({ ...now, scope }))}
          disabled={saving}
        />
        <div className="space-y-1.5">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={draft.envAllowed}
              onCheckedChange={(checked) => set('envAllowed')(checked === true)}
            />
            {t(
              'settings.apiKeys.form.env',
              'Let programs use it through Orca (`orca keys run`, bots)'
            )}
          </label>
          {draft.envAllowed ? (
            <Input
              className="ml-6 w-[calc(100%-1.5rem)]"
              aria-label={t('settings.apiKeys.form.envName', 'Variable name')}
              value={draft.envName}
              placeholder={
                draft.name || t('settings.apiKeys.form.namePlaceholder', 'OPENWEATHER_KEY')
              }
              onChange={(event) => set('envName')(event.target.value)}
            />
          ) : null}
          <p className="text-2xs text-muted-foreground">
            {t(
              'settings.apiKeys.form.envHint',
              "The program gets a placeholder and a local Orca address, never the key; Orca adds the key to its requests to the hosts above. Programs that can't change their API address, or that sign requests with the key themselves, can't use this."
            )}
          </p>
        </div>
        <BrowserPasswordAgentAccessField value={access} onChange={setAccess} />
        <ApiKeyUseLimitsField
          draft={draft}
          usedToday={usedToday}
          onChange={(next) => setDraft((current) => ({ ...current, ...next }))}
        />
        <div className="space-y-1.5">
          <Label htmlFor="api-key-note">{t('settings.apiKeys.form.note', 'Note')}</Label>
          <Textarea
            id="api-key-note"
            value={draft.note}
            rows={2}
            placeholder={
              entry ? t('settings.apiKeys.form.noteKeep', 'Leave empty to keep the saved note') : ''
            }
            onChange={(event) => set('note')(event.target.value)}
          />
        </div>
        {entry ? <ApiKeyAuditList entryId={entry.id} /> : null}
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" size="sm" onClick={() => onDone(false)}>
          {t('settings.apiKeys.form.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!canSave || saving}>
          {t('settings.apiKeys.form.save', 'Save')}
        </Button>
      </DialogFooter>
    </form>
  )
}
