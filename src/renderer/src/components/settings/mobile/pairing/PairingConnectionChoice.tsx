import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { MobilePairingPathOption } from '@/components/mobile/pairing/MobilePairingPathOption'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'

/** Whether the phone reaches the host through Orca Relay or its own network. */
export function PairingConnectionChoice({
  host,
  mode,
  onChange
}: {
  host: string
  mode: MobilePairingConnectionMode
  onChange: (mode: MobilePairingConnectionMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const optionRefs = useRef<Record<MobilePairingConnectionMode, HTMLDivElement | null>>({
    automatic: null,
    'local-only': null
  })

  const handleArrowKeys = (event: React.KeyboardEvent): void => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      return
    }
    const target = event.target
    if (!(target instanceof HTMLElement) || target.getAttribute('role') !== 'radio') {
      return
    }
    event.preventDefault()
    const next: MobilePairingConnectionMode = mode === 'automatic' ? 'local-only' : 'automatic'
    onChange(next)
    optionRefs.current[next]?.focus()
  }

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-foreground">
        {t('auto.components.settings.MobilePairingSetupSection.step1Title', 'Connection')}
      </p>
      <div
        role="radiogroup"
        aria-label={t(
          'components.settings.mobile.remote.pathGroup',
          'How the phone reaches {{host}}',
          { host }
        )}
        onKeyDown={handleArrowKeys}
        className="overflow-hidden rounded-md border border-border"
      >
        <MobilePairingPathOption
          optionRef={(el) => {
            optionRefs.current.automatic = el
          }}
          selected={mode === 'automatic'}
          tabIndex={mode === 'automatic' ? 0 : -1}
          positionInSet={1}
          setSize={2}
          onSelect={() => onChange('automatic')}
          title={t(
            'auto.components.settings.MobilePairingConnectionOptions.anywhereTitle',
            'Orca Relay'
          )}
          description={t(
            'components.settings.mobile.remote.relayDescription',
            'Phone can be on cellular or any Wi‑Fi. Uses {{host}}’s Orca account.',
            { host }
          )}
        />
        <div className="border-t border-border" />
        <MobilePairingPathOption
          optionRef={(el) => {
            optionRefs.current['local-only'] = el
          }}
          selected={mode === 'local-only'}
          tabIndex={mode === 'local-only' ? 0 : -1}
          positionInSet={2}
          setSize={2}
          onSelect={() => onChange('local-only')}
          title={t('auto.components.settings.MobilePairingConnectionOptions.localTitle', 'LAN')}
          description={t(
            'components.settings.mobile.remote.localDescription',
            'Phone must be on the same network or Tailscale as {{host}}.',
            { host }
          )}
        />
      </div>
    </div>
  )
}
