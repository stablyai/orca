import type React from 'react'
import { useState } from 'react'
import { Lock } from 'lucide-react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboSecretAddress } from '../../../../shared/quibo/organisation-secrets'

export function QuiboOverridesBadge(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-testid="quibo-overrides-org"
      className="shrink-0 rounded-full border border-status-warning-border px-1.5 py-0.5 text-3xs font-medium text-status-warning-text"
    >
      {t('quibo.shell.secrets.overrides', 'overrides org')}
    </span>
  )
}

export function QuiboHeldBackBadge(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-testid="quibo-held-back"
      className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-3xs font-medium text-muted-foreground"
    >
      {t('quibo.shell.secrets.heldBack', 'not given to agents')}
    </span>
  )
}

/** One kept secret; its value is only in this window between Reveal and Hide. */
export function QuiboSecretRow({
  address,
  overrides,
  heldBack,
  canReveal,
  canSeal,
  busy,
  onReplace,
  onDelete
}: {
  address: QuiboSecretAddress
  overrides: boolean
  heldBack: boolean
  /** The secret is on this window's own computer. */
  canReveal: boolean
  canSeal: boolean
  busy: boolean
  onReplace: () => void
  onDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [shown, setShown] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const { name } = address
  const reveal = window.api.quiboSecrets?.reveal

  const toggle = async (): Promise<void> => {
    if (shown !== null) {
      setShown(null)
      return
    }
    const answer = await reveal?.(address).catch(() => null)
    const value = answer && 'value' in answer ? answer.value : null
    setShown(value)
    setFailed(value === null)
  }
  const remove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('quibo.shell.secrets.deleteTitle', 'Delete {{name}}?', { name }),
      description: t(
        'quibo.shell.secrets.deleteDescription',
        'Its value is removed and cannot be brought back.'
      ),
      confirmLabel: t('quibo.shell.secrets.delete', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (confirmed) {
      onDelete()
    }
  }

  return (
    <div data-settings-row="" className="flex flex-wrap items-center gap-x-4 gap-y-1 py-[9px]">
      <div className="flex min-w-0 grow basis-52 items-center gap-1.5" data-quibo-secret={name}>
        <span className="truncate font-mono text-sm" title={name}>
          {name}
        </span>
        {overrides ? <QuiboOverridesBadge /> : null}
        {heldBack ? <QuiboHeldBackBadge /> : null}
      </div>
      <div className="min-w-0 grow-[2] basis-24">
        {shown === null ? (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock aria-hidden className="size-3.5 shrink-0 opacity-70" />
            <span aria-label={t('quibo.shell.secrets.hidden', 'Hidden value')}>••••••••••••</span>
          </span>
        ) : (
          <span className="block max-h-24 overflow-y-auto font-mono text-xs break-all whitespace-pre-wrap scrollbar-sleek">
            {shown}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1">
        {canReveal && reveal ? (
          <Button type="button" size="xs" variant="ghost" onClick={() => void toggle()}>
            {shown === null
              ? t('quibo.shell.secrets.reveal', 'Reveal')
              : t('quibo.shell.secrets.hide', 'Hide')}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy || !canSeal}
          onClick={() => {
            setShown(null)
            onReplace()
          }}
        >
          {t('quibo.shell.secrets.replace', 'Replace')}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => void remove()}
        >
          {t('quibo.shell.secrets.delete', 'Delete')}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="w-full text-xs text-destructive">
          {t(
            'quibo.shell.secrets.revealFailed',
            'The operating system did not open this secret. Unlock its password store and try again, or replace the value.'
          )}
        </p>
      ) : null}
    </div>
  )
}
