import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { VAST_SSH_USERNAME } from '#shared/vast/vast-instance-types'
import {
  vastInstanceName,
  type VastPickerRow,
  type VastPickerState
} from './use-vast-instance-picker'

export function AddRemoteHostVastPicker({
  state,
  onSelect,
  onSaveKey,
  onForgetKey,
  onRefresh,
  onBack
}: {
  state: VastPickerState
  onSelect: (row: VastPickerRow) => void
  onSaveKey: (key: string) => void
  onForgetKey: () => void
  onRefresh: () => void
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const keyInputId = useId()
  const keyErrorId = useId()
  const [key, setKey] = useState('')
  const trimmedKey = key.trim()
  const keyError =
    state.view !== 'key' || state.error === null
      ? null
      : state.error === 'key-rejected'
        ? t(
            'auto.components.sidebar.AddRemoteHostDialog.vastKeyRejected',
            'Vast.ai refused this key. Check that it is current and allowed to read instances.'
          )
        : t(
            'auto.components.sidebar.AddRemoteHostDialog.vastNoSecureStorage',
            'This computer has no secure storage for the key, so Orca did not save it.'
          )

  // A refused key is still on disk, so it must stay forgettable without pasting another first.
  const hasSavedKey =
    state.view === 'instances' ||
    state.view === 'failed' ||
    (state.view === 'key' && state.error === 'key-rejected' && !state.saving)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <DialogHeader className="text-left">
        <DialogTitle>
          {t(
            'auto.components.sidebar.AddRemoteHostDialog.vastPickerTitle',
            'Choose a Vast.ai instance'
          )}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.sidebar.AddRemoteHostDialog.vastPickerDescription',
            'Pick a running instance to fill the form. Orca only reads your instance list; it never rents, starts or stops anything.'
          )}
        </DialogDescription>
      </DialogHeader>

      {state.view === 'key' ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (trimmedKey && !state.saving) {
              onSaveKey(trimmedKey)
              setKey('')
            }
          }}
        >
          <label htmlFor={keyInputId} className="text-sm font-medium">
            {t('auto.components.sidebar.AddRemoteHostDialog.vastKeyLabel', 'Vast.ai API key')}
          </label>
          <div className="flex items-center gap-2">
            <Input
              id={keyInputId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={key}
              disabled={state.saving}
              aria-invalid={keyError !== null}
              aria-describedby={keyError ? keyErrorId : undefined}
              placeholder={t(
                'auto.components.sidebar.AddRemoteHostDialog.vastKeyPlaceholder',
                'Paste your key'
              )}
              onChange={(event) => setKey(event.target.value)}
              className="min-w-0 flex-1"
            />
            <Button type="submit" disabled={!trimmedKey || state.saving}>
              {state.saving
                ? t('auto.components.sidebar.AddRemoteHostDialog.vastKeySaving', 'Saving…')
                : t('auto.components.sidebar.AddRemoteHostDialog.vastKeySave', 'Save key')}
            </Button>
          </div>
          {keyError ? (
            <p id={keyErrorId} role="alert" className="text-xs text-destructive">
              {keyError}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.sidebar.AddRemoteHostDialog.vastKeyPurpose',
              'Orca uses the key to read your instance list. A key limited to reading instances is enough. It is stored encrypted on this computer and never shown again.'
            )}
          </p>
        </form>
      ) : (
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-card">
          {state.view === 'loading' ? (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">
              {t(
                'auto.components.sidebar.AddRemoteHostDialog.vastLoading',
                'Reading your Vast.ai instances…'
              )}
            </p>
          ) : state.view === 'failed' ? (
            <div className="px-3 py-8 text-center text-sm text-muted-foreground">
              <p>
                {state.reason === 'rate-limited'
                  ? t(
                      'auto.components.sidebar.AddRemoteHostDialog.vastRateLimited',
                      'Vast.ai is limiting requests. Try again in a moment.'
                    )
                  : state.reason === 'unreachable'
                    ? t(
                        'auto.components.sidebar.AddRemoteHostDialog.vastUnreachable',
                        'Could not reach Vast.ai. Check your connection.'
                      )
                    : t(
                        'auto.components.sidebar.AddRemoteHostDialog.vastUnexpectedAnswer',
                        'Vast.ai sent an answer Orca could not read.'
                      )}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={onRefresh}
              >
                {t('auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerRetry', 'Try again')}
              </Button>
            </div>
          ) : state.rows.length === 0 ? (
            <div className="px-3 py-8 text-center text-sm text-muted-foreground">
              <p className="font-medium text-foreground">
                {t(
                  'auto.components.sidebar.AddRemoteHostDialog.vastEmpty',
                  'No instances on this Vast.ai account'
                )}
              </p>
              <p className="mt-1">
                {t(
                  'auto.components.sidebar.AddRemoteHostDialog.vastEmptyHint',
                  'Rent one on Vast.ai, then refresh this list.'
                )}
              </p>
            </div>
          ) : (
            <ul
              aria-label={t(
                'auto.components.sidebar.AddRemoteHostDialog.vastInstancesLabel',
                'Vast.ai instances'
              )}
              className="divide-y divide-border/70"
            >
              {state.rows.map((row) => (
                <li key={row.id}>
                  <VastInstanceRow row={row} onSelect={onSelect} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {state.view === 'instances' ? (
        <p className="text-xs text-muted-foreground">
          {state.truncated
            ? t(
                'auto.components.sidebar.AddRemoteHostDialog.vastTruncated',
                'Showing the first {{count}} instances.',
                {
                  count: state.rows.length
                }
              )
            : t(
                'auto.components.sidebar.AddRemoteHostDialog.vastSshKeyNote',
                'The instance must already accept your SSH key. Its address can change when it restarts.'
              )}
        </p>
      ) : null}

      <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-2">
          {state.view === 'instances' || state.view === 'failed' ? (
            <Button type="button" variant="secondary" onClick={onRefresh}>
              {t('auto.components.sidebar.AddRemoteHostDialog.vastRefresh', 'Refresh')}
            </Button>
          ) : null}
          {hasSavedKey ? (
            <Button type="button" variant="ghost" onClick={onForgetKey}>
              {t('auto.components.sidebar.AddRemoteHostDialog.vastForgetKey', 'Forget key')}
            </Button>
          ) : null}
        </div>
        <Button type="button" variant="outline" onClick={onBack} className="w-full sm:w-auto">
          {t('auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerBack', 'Back')}
        </Button>
      </div>
    </div>
  )
}

function VastInstanceRow({
  row,
  onSelect
}: {
  row: VastPickerRow
  onSelect: (row: VastPickerRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hardware = [
    row.gpuName
      ? row.gpuCount && row.gpuCount > 1
        ? `${row.gpuCount}× ${row.gpuName}`
        : row.gpuName
      : null,
    row.dollarsPerHour !== null
      ? t('auto.components.sidebar.AddRemoteHostDialog.vastHourlyPrice', '${{price}}/hr', {
          price: row.dollarsPerHour.toFixed(3)
        })
      : null
  ].filter((part): part is string => part !== null)
  return (
    <button
      type="button"
      disabled={row.ssh === null || row.alreadyInOrca}
      className={cn(
        'flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left',
        'hover:bg-accent focus-visible:bg-accent focus-visible:outline-none',
        'disabled:cursor-not-allowed disabled:opacity-50'
      )}
      onClick={() => onSelect(row)}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{vastInstanceName(row)}</div>
        <div className="truncate text-xs text-muted-foreground">
          {row.ssh
            ? `${VAST_SSH_USERNAME}@${row.ssh.host}:${row.ssh.port}`
            : t(
                'auto.components.sidebar.AddRemoteHostDialog.vastNoSshAddress',
                'No SSH address until it is running'
              )}
        </div>
        {hardware.length > 0 ? (
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground/80">
            {hardware.join(' · ')}
          </div>
        ) : null}
      </div>
      <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
        {row.status ? <Badge variant="compactMuted">{row.status}</Badge> : null}
        {row.alreadyInOrca ? (
          <Badge variant="success">
            {t('auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerInOrca', 'In Orca')}
          </Badge>
        ) : null}
      </div>
    </button>
  )
}
