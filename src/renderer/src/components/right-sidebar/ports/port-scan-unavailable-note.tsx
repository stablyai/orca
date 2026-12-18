import React from 'react'
import { useTranslate } from '@/i18n/use-translate'

/** Host scan failures often quote an unbroken socket path, so the note must wrap inside the sidebar. */
export function PortScanUnavailableNote({
  subject,
  reason
}: {
  subject: string
  reason: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-b border-border px-3 py-2 text-xs text-muted-foreground wrap-anywhere">
      {t(
        'auto.components.right.sidebar.PortsPanel.f59c783b7a',
        'Port scan unavailable on {{value0}}: {{value1}}',
        { value0: subject, value1: reason }
      )}
    </div>
  )
}
