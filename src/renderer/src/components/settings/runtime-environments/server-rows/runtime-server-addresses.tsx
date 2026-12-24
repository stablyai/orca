import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import {
  PAIRED_ADDRESS_ID,
  type RuntimeEnvironmentAddressChange,
  type RuntimeEnvironmentAddresses,
  type RuntimeEnvironmentAddressFailure
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { Button } from '../../../ui/button'
import { useFieldError } from '../../../ui/field-error'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'

const AUTOMATIC = 'automatic'

function failureText(reason: RuntimeEnvironmentAddressFailure, t: Translate): string {
  switch (reason) {
    case 'invalid':
      return t(
        'auto.components.settings.serverAddresses.invalid',
        'Enter an address like 192.168.1.20:6768 or wss://orca.example.com.'
      )
    case 'duplicate':
      return t(
        'auto.components.settings.serverAddresses.duplicate',
        'This server already has that address.'
      )
    case 'too-many':
      return t(
        'auto.components.settings.serverAddresses.tooMany',
        'Remove an address before adding another.'
      )
    case 'different-server':
      return t(
        'auto.components.settings.serverAddresses.differentServer',
        'A different Orca server answers there, so it wasn’t added.'
      )
    case 'unreachable':
      return t(
        'auto.components.settings.serverAddresses.unreachable',
        'Orca couldn’t reach this server there, so it wasn’t added.'
      )
  }
}

async function requestChange(
  selector: string,
  change: RuntimeEnvironmentAddressChange
): Promise<{ saved: boolean; refusal: RuntimeEnvironmentAddressFailure | null }> {
  try {
    const result = await window.api.runtimeEnvironments.changeAddresses?.({ selector, change })
    return { saved: result?.ok === true, refusal: result && !result.ok ? result.reason : null }
  } catch (error) {
    toast.error(
      readIpcErrorDetail(error) ?? (error instanceof Error ? error.message : String(error))
    )
    return { saved: false, refusal: null }
  }
}

/** The addresses one server answers at: their order, which is in use, and adding another. */
export function RuntimeServerAddresses({
  server
}: {
  server: RuntimeEnvironmentAddresses
}): React.JSX.Element {
  const t = useTranslate()
  const modeId = useId()
  const inputId = useId()
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState(false)
  const [failure, setFailure] = useState<RuntimeEnvironmentAddressFailure | null>(null)
  const field = useFieldError(failure && failureText(failure, t))
  const { addresses, pinnedId, activeId, environmentId } = server

  const apply = async (change: RuntimeEnvironmentAddressChange): Promise<void> => {
    const { refusal } = await requestChange(environmentId, change)
    if (refusal) {
      toast.error(
        t(
          'auto.components.settings.serverAddresses.gone',
          'That address is no longer in this server’s list.'
        )
      )
    }
  }
  const add = async (address: string): Promise<void> => {
    setAdding(true)
    setFailure(null)
    const { saved, refusal } = await requestChange(environmentId, { kind: 'add', address })
    setAdding(false)
    setFailure(refusal)
    if (saved) {
      // Checking takes a while; keep what was typed meanwhile.
      setDraft((typed) => (typed === address ? '' : typed))
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
      {addresses.length > 1 ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <Label id={modeId} variant="settings">
              {t('auto.components.settings.serverAddresses.connectOver', 'Connect over')}
            </Label>
            <Select
              value={pinnedId ?? AUTOMATIC}
              onValueChange={(value) =>
                apply({ kind: 'pin', id: value === AUTOMATIC ? null : value })
              }
            >
              <SelectTrigger size="xs" className="min-w-0 max-w-64" aria-labelledby={modeId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTOMATIC}>
                  {t('auto.components.settings.serverAddresses.automatic', 'Automatic')}
                </SelectItem>
                {addresses.map(({ id, host }) => (
                  <SelectItem key={id} value={id}>
                    {host}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <ol className="space-y-0.5">
            {addresses.map(({ id, host }, index) => (
              <li key={id} className="flex min-h-6 items-center gap-2">
                <span className="min-w-0 truncate font-mono text-foreground">{host}</span>
                {id === PAIRED_ADDRESS_ID ? (
                  <span className="shrink-0 text-muted-foreground">
                    {t('auto.components.settings.serverAddresses.paired', 'Paired')}
                  </span>
                ) : null}
                {id === activeId ? (
                  <span className="shrink-0 text-muted-foreground">
                    {t('auto.components.settings.serverAddresses.current', 'Current')}
                  </span>
                ) : null}
                <span className="ml-auto flex shrink-0 items-center">
                  <AddressAction
                    label={t(
                      'auto.components.settings.serverAddresses.moveUp',
                      'Move {{host}} up',
                      { host }
                    )}
                    disabled={index === 0}
                    onClick={() => apply({ kind: 'move', id, by: -1 })}
                  >
                    <ArrowUp />
                  </AddressAction>
                  <AddressAction
                    label={t(
                      'auto.components.settings.serverAddresses.moveDown',
                      'Move {{host}} down',
                      { host }
                    )}
                    disabled={index === addresses.length - 1}
                    onClick={() => apply({ kind: 'move', id, by: 1 })}
                  >
                    <ArrowDown />
                  </AddressAction>
                  {id === PAIRED_ADDRESS_ID ? (
                    // Pairing again is what replaces it.
                    <span className="size-6" />
                  ) : (
                    <AddressAction
                      label={t(
                        'auto.components.settings.serverAddresses.remove',
                        'Remove {{host}}',
                        { host }
                      )}
                      onClick={() => apply({ kind: 'remove', id })}
                    >
                      <Trash2 />
                    </AddressAction>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      <form
        className="space-y-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          if (!adding && draft.trim()) {
            void add(draft)
          }
        }}
      >
        <Label htmlFor={inputId} variant="settings">
          {t('auto.components.settings.serverAddresses.addLabel', 'Add another address')}
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id={inputId}
            {...field.props}
            variant="code"
            density="compact"
            className="min-w-0 flex-1"
            value={draft}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder="192.168.1.20:6768"
            onChange={(event) => {
              setDraft(event.target.value)
              setFailure(null)
            }}
          />
          <Button type="submit" size="xs" variant="outline" disabled={adding || !draft.trim()}>
            {adding ? <LoadingSpinner className="size-3" /> : null}
            {t('auto.components.settings.serverAddresses.add', 'Add')}
          </Button>
        </div>
        {field.hint}
      </form>
      <p className="text-muted-foreground">
        {addresses.length === 1
          ? t(
              'auto.components.settings.serverAddresses.addHelp',
              'Orca can switch between addresses, such as a local one at home and a public one elsewhere.'
            )
          : pinnedId === null
            ? t(
                'auto.components.settings.serverAddresses.automaticHelp',
                'Automatic uses the highest address in the list that answers, and switches when that changes.'
              )
            : t(
                'auto.components.settings.serverAddresses.pinnedHelp',
                'Only the chosen address is used, even when it doesn’t answer.'
              )}
      </p>
    </div>
  )
}

function AddressAction({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
