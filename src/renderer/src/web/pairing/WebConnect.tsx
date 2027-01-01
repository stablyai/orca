import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { cleanPastedPairingCode } from '#shared/remote-runtime/pairing/pasted-pairing-code'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Cable, Loader2, Server, ShieldAlert, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  clearStoredWebRuntimeEnvironment,
  createStoredWebRuntimeEnvironment,
  isMixedContentWebSocket,
  readStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment
} from './web-runtime-environment'
import type { HostAccessLinkErrorKind } from '#shared/remote-runtime/pairing/remote-pairing-address'
import { translateHostAccessLinkError } from '@/lib/remote-pairing/remote-pairing-copy'
import { pairingInputProblem, parseWebPairingInput } from './web-pairing'
import { WebRuntimeClient } from '../runtime/client/web-runtime-client'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { errorMessage } from '../../../../shared/errors/error-message'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { readWebDeviceKeySupport } from '../runtime/security/web-device-key-support'
import { webSessionPairingGuidance } from './web-pairing-security-guidance'

type WebConnectProps = {
  initialPairingInput: string | null
  /** Set when the page was opened with a pairing link that can't be read. */
  pairingLinkProblem: HostAccessLinkErrorKind | null
  /** The link points at a different server than the saved one; wait for the user to connect. */
  confirmReplacingSavedServer?: boolean
  canKeepSavedServer: boolean
  onConnected: () => void
}

function describePairingProblem(problem: HostAccessLinkErrorKind, t: Translate): string {
  return problem === 'invalid-input'
    ? t(
        'auto.web.WebConnect.invalidPairingInput',
        'Enter a valid Orca pairing URL or pairing code.'
      )
    : translateHostAccessLinkError(problem, t)
}

export default function WebConnect({
  initialPairingInput,
  pairingLinkProblem,
  confirmReplacingSavedServer = false,
  canKeepSavedServer,
  onConnected
}: WebConnectProps): React.JSX.Element {
  const t = useTranslate()
  const existingEnvironment = readStoredWebRuntimeEnvironment()
  const [name, setName] = useState(
    (!confirmReplacingSavedServer && existingEnvironment?.name) || 'Orca Server'
  )
  const [pairingCode, setPairingCode] = useState(initialPairingInput ?? '')
  const [error, setError] = useState(
    pairingLinkProblem && describePairingProblem(pairingLinkProblem, t)
  )
  const [connecting, setConnecting] = useState(false)
  const cleanedPairingCode = cleanPastedPairingCode(pairingCode)
  const parsedOffer = useMemo(() => parseWebPairingInput(cleanedPairingCode), [cleanedPairingCode])
  const autoConnectAttempted = useRef(false)
  const pendingClient = useRef<WebRuntimeClient | null>(null)
  const sessionGuidance = webSessionPairingGuidance(readWebDeviceKeySupport(), t)
  const replacedEnvironment = confirmReplacingSavedServer ? existingEnvironment : null

  const stopConnecting = (): void => {
    pendingClient.current?.close()
    pendingClient.current = null
    setConnecting(false)
  }

  const connect = async (): Promise<void> => {
    setError(null)
    if (!parsedOffer) {
      setError(describePairingProblem(pairingInputProblem(cleanedPairingCode), t))
      return
    }
    if (parsedOffer.scope === 'mobile') {
      setError(
        t(
          'auto.web.WebConnect.mobileScopeRejected',
          'This QR code grants limited (mobile) access. To use the full web app, open the browser access link from Settings → Runtime Environments → Share this Orca server → New Link.'
        )
      )
      return
    }
    if (isMixedContentWebSocket(parsedOffer.endpoint)) {
      setError(
        t(
          'auto.web.WebConnect.mixedContentWebSocket',
          'This HTTPS page cannot connect to a plain ws:// Orca server. Open the web client over HTTP or pair with a wss:// endpoint.'
        )
      )
      return
    }
    setConnecting(true)
    const environment = createStoredWebRuntimeEnvironment({
      name,
      offer: parsedOffer,
      previousEnvironment: existingEnvironment
    })
    const client = new WebRuntimeClient(pairedRuntimeConnectionFromOffer(parsedOffer))
    pendingClient.current = client
    try {
      const response = await client.call('status.get', undefined, { totalTimeoutMs: 15_000 })
      // A reply can arrive after Keep or Clear has dismissed this attempt.
      if (pendingClient.current !== client) {
        return
      }
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      // Why: older pairing offers may not carry scope metadata. The server
      // stamps it onto status.get so those links still fail before app entry.
      if ((response.result as RuntimeStatus | null)?.deviceScope === 'mobile') {
        setError(
          t(
            'auto.web.WebConnect.mobileScopeRejected',
            'This QR code grants limited (mobile) access. To use the full web app, open the browser access link from Settings → Runtime Environments → Share this Orca server → New Link.'
          )
        )
        return
      }
      saveStoredWebRuntimeEnvironment({
        ...environment,
        runtimeId: response._meta.runtimeId,
        lastUsedAt: Date.now()
      })
      onConnected()
    } catch (err) {
      if (pendingClient.current === client) {
        setError(errorMessage(err))
      }
    } finally {
      if (pendingClient.current === client) {
        stopConnecting()
      }
    }
  }

  // Check deep links here before replacing a saved server, unless confirmation is required.
  const autoConnect = useEffectEvent(() => void connect())
  useEffect(() => {
    if (
      autoConnectAttempted.current ||
      confirmReplacingSavedServer ||
      !initialPairingInput ||
      !parsedOffer
    ) {
      return
    }
    autoConnectAttempted.current = true
    autoConnect()
  }, [confirmReplacingSavedServer, initialPairingInput, parsedOffer])

  const keep = (): void => {
    stopConnecting()
    onConnected()
  }

  const clear = (): void => {
    stopConnecting()
    clearStoredWebRuntimeEnvironment()
    setPairingCode('')
    setError(null)
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-6 text-foreground">
      <div className="flex w-full max-w-[520px] flex-col gap-5 rounded-lg border border-border bg-card p-5 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted">
            <Server size={18} aria-hidden />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-semibold leading-6">
              {t('auto.web.WebConnect.e3bcd082ac', 'Connect to Orca')}
            </h1>
            <p className="mt-1 text-sm leading-5 text-muted-foreground">
              {t(
                'auto.web.WebConnect.3affe7de3a',
                'Paste a pairing URL from an Orca server that this browser can reach.'
              )}
            </p>
          </div>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="web-runtime-name">
            {t('auto.web.WebConnect.cb4d287238', 'Server name')}
          </Label>
          <Input
            id="web-runtime-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="web-runtime-pairing-code">
            {t('auto.web.WebConnect.7a566540de', 'Pairing URL or code')}
          </Label>
          <Input
            id="web-runtime-pairing-code"
            value={pairingCode}
            onChange={(event) => {
              setPairingCode(event.target.value)
              setError(null)
            }}
            placeholder={t('auto.web.WebConnect.27393856e4', 'orca://pair?code=...')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        {replacedEnvironment && (
          <div className="flex items-start gap-2 rounded-md border border-border bg-muted px-3 py-2 text-xs leading-5 text-foreground">
            <ShieldAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
            <p className="min-w-0 break-words">
              {t(
                'auto.web.WebConnect.replaceSavedServer',
                'This link connects to a different server than "{{name}}" ({{endpoint}}). Connect only if you trust the endpoint below.',
                {
                  name: replacedEnvironment.name,
                  endpoint: replacedEnvironment.endpoints[0]?.endpoint ?? ''
                }
              )}
            </p>
          </div>
        )}

        {sessionGuidance && (
          <div className="rounded-md border border-border bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">
            {sessionGuidance}
          </div>
        )}

        {parsedOffer && (
          <div className="rounded-md border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
            {t('auto.web.WebConnect.4a4c017be1', 'Endpoint:')}{' '}
            <span className="break-all font-mono text-foreground">{parsedOffer.endpoint}</span>
          </div>
        )}

        {error && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          {existingEnvironment && canKeepSavedServer ? (
            <Button type="button" variant="outline" onClick={keep}>
              {t('auto.web.WebConnect.keepSavedServer', 'Keep saved server')}
            </Button>
          ) : (
            <Button type="button" variant="outline" onClick={clear} className="gap-2">
              <Trash2 size={15} aria-hidden />
              {t('auto.web.WebConnect.2cf9e5a294', 'Clear saved server')}
            </Button>
          )}
          <Button
            type="button"
            onClick={() => void connect()}
            disabled={connecting || !pairingCode.trim()}
            className="gap-2"
          >
            {connecting ? (
              <Loader2 size={15} className="animate-spin" aria-hidden />
            ) : (
              <Cable size={15} aria-hidden />
            )}
            {/* Page translation replaces bare text nodes, which crashes the icon swap beside them. */}
            <span>{t('auto.web.WebConnect.b411ec0069', 'Connect')}</span>
          </Button>
        </div>
      </div>
    </div>
  )
}
