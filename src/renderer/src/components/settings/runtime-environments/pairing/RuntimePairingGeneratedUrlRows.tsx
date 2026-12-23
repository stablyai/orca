import { Check, Copy } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import {
  classifyBrowserLinkUrl,
  stripBrowserLinkPairingFragment,
  type BrowserLinkUnavailableReason
} from '../../../../../../shared/remote-runtime/pairing/browser-link-https-policy'
import { resolveBrowserLinkUnavailableGuidance } from './runtime-pairing-link-state'

export function GeneratedUrlRow({
  label,
  description,
  value,
  copied,
  onCopy
}: {
  label: string
  description?: string
  value: string
  copied: boolean
  onCopy: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-background/70 px-2 py-1.5">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-[11px] text-muted-foreground">
          {value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onCopy}
          aria-label={t(
            'auto.components.settings.RuntimePairingGeneratedUrlRows.0495f68959',
            'Copy {{value0}}',
            { value0: label }
          )}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
        <span role="status" className="sr-only">
          {copied && t('auto.components.editor.CheckRunCopyButton.copied', 'Copied')}
        </span>
      </div>
    </div>
  )
}

export function BrowserLinkRow({
  showLink,
  webClientUrl,
  runtimePairingUrl,
  browserLinkUnavailableReason,
  httpsOnly,
  copied,
  onCopy
}: {
  showLink: boolean
  webClientUrl: string | null
  runtimePairingUrl: string | null
  browserLinkUnavailableReason: BrowserLinkUnavailableReason | null
  httpsOnly: boolean
  copied: boolean
  onCopy: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const scheme = webClientUrl
    ? classifyBrowserLinkUrl(stripBrowserLinkPairingFragment(webClientUrl))?.scheme
    : null
  const label = webClientUrl
    ? scheme === 'https'
      ? t(
          'auto.components.settings.RuntimePairingUrlGenerator.browserLinkHttpsLabel',
          'Browser link (HTTPS)'
        )
      : t(
          'auto.components.settings.RuntimePairingUrlGenerator.browserLinkHttpLabel',
          'Browser link (HTTP)'
        )
    : t('auto.components.settings.RuntimePairingUrlGenerator.browserLinkLabel', 'Browser link')
  if (showLink && webClientUrl) {
    return (
      <GeneratedUrlRow
        label={label}
        description={t(
          'auto.components.settings.RuntimePairingUrlGenerator.1ca2e5194d',
          'Use this URL from a browser that can reach the selected address.'
        )}
        value={webClientUrl}
        copied={copied}
        onCopy={onCopy}
      />
    )
  }
  if (showLink && runtimePairingUrl) {
    const guidance = resolveBrowserLinkUnavailableGuidance({
      browserLinkUnavailableReason,
      httpsOnly
    })
    return (
      <UnavailableUrlRow
        label={label}
        description={
          guidance === 'https_only_required'
            ? t(
                'auto.components.settings.RuntimePairingUrlGenerator.httpsOnlyBlockedHelp',
                'Browser link withheld because HTTPS-only browser links are required, but this address is plain HTTP outside loopback. Configure an HTTPS endpoint (a wss:// custom address or reverse proxy) or use an authenticated tunnel that terminates on loopback. The access link still works for Orca clients.'
              )
            : guidance === 'https_only_unreadable'
              ? t(
                  'auto.components.settings.RuntimePairingUrlGenerator.httpsOnlyUnreadableHelp',
                  'Browser link withheld because Orca could not read the HTTPS-only browser links setting, and this address is plain HTTP outside loopback. Restart Orca and create a new link, or use an HTTPS endpoint. The access link still works for Orca clients.'
                )
              : guidance === 'https_only_disabled'
                ? t(
                    'auto.components.settings.RuntimePairingUrlGenerator.httpsOnlyWasRequiredHelp',
                    'No browser link was offered for this link because HTTPS-only browser links were required when it was created. HTTPS-only is now off, so create a new link to get a browser link for this address. The access link still works for Orca clients.'
                  )
                : t(
                    'auto.components.settings.RuntimePairingUrlGenerator.f7cafdc9f3',
                    'Browser link unavailable in this build. The pairing URL still works for Orca clients.'
                  )
        }
      />
    )
  }
  return null
}

export function UnavailableUrlRow({
  label,
  description
}: {
  label: string
  description: string
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <div className="rounded-md border border-border/60 px-2 py-1.5">
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
    </div>
  )
}
