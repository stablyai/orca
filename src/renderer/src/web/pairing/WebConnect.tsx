import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from 'react'
import { Cable, Loader2, Server, ShieldAlert, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  clearStoredWebRuntimeEnvironment,
  clearStoredWebRuntimeEnvironmentIfUnchanged,
  createStoredWebRuntimeEnvironment,
  isMixedContentWebSocket,
  isStoredPairingDamaged,
  readStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment
} from './web-runtime-environment'
import { decodeWebPairingInput, parseWebPairingInput } from './web-pairing'
import { WebRuntimeClient } from '../runtime/client/web-runtime-client'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { errorMessage } from '../../../../shared/errors/error-message'
import { useTranslate } from '@/i18n/use-translate'
import { readWebDeviceKeySupport } from '../runtime/security/web-device-key-support'
import { webSessionPairingGuidance } from './web-pairing-security-guidance'

type WebConnectProps = {
  initialPairingInput: string | null
  /** The link points at a different server than the saved one; wait for the user to connect. */
  confirmReplacingSavedServer?: boolean
  onConnected: () => void
}

export default function WebConnect({
  initialPairingInput,
  confirmReplacingSavedServer = false,
  onConnected
}: WebConnectProps): React.JSX.Element {
  const t = useTranslate()
  const [, refreshExistingEnvironment] = useReducer((count: number) => count + 1, 0)
  const existingEnvironment = readStoredWebRuntimeEnvironment()
  // Why state: clearing must target the pairing this screen showed, not one another tab saved since.
  const [damagedEnvironment, setDamagedEnvironment] = useState(() =>
    existingEnvironment && isStoredPairingDamaged(existingEnvironment) ? existingEnvironment : null
  )
  const [name, setName] = useState(
    (!confirmReplacingSavedServer && existingEnvironment?.name) || 'Orca Server'
  )
  const [pairingCode, setPairingCode] = useState(initialPairingInput ?? '')
  const [error, setError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const parsedOffer = useMemo(() => parseWebPairingInput(pairingCode), [pairingCode])
  const refusedOffer = parsedOffer ? null : decodeWebPairingInput(pairingCode)
  const invalidPairingMessage = t(
    'auto.web.WebConnect.invalidPairingInput',
    'Enter a valid Orca pairing URL or pairing code.'
  )
  const mobileScopeMessage = t(
    'auto.web.WebConnect.mobileScopeRejected',
    'This QR code grants limited (mobile) access. To use the full web app, open the browser access link from Settings → Runtime Environments → Share this Orca server → New Link.'
  )
  const refusedOfferMessage =
    refusedOffer?.scope === 'mobile' ? mobileScopeMessage : invalidPairingMessage
  const visibleError = refusedOffer ? refusedOfferMessage : error
  const autoConnectAttempted = useRef(false)
  const sessionGuidance = webSessionPairingGuidance(readWebDeviceKeySupport(), t)
  const replacedEnvironment = confirmReplacingSavedServer ? existingEnvironment : null

  const connect = async (): Promise<void> => {
    setError(null)
    if (!parsedOffer) {
      setError(refusedOfferMessage)
      return
    }
    if (parsedOffer.scope === 'mobile') {
      setError(mobileScopeMessage)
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
    try {
      const response = await client.call('status.get', undefined, { timeoutMs: 15_000 })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      // Why: older pairing offers may not carry scope metadata. The server
      // stamps it onto status.get so those links still fail before app entry.
      if ((response.result as RuntimeStatus | null)?.deviceScope === 'mobile') {
        setError(mobileScopeMessage)
        return
      }
      saveStoredWebRuntimeEnvironment({
        ...environment,
        runtimeId: response._meta.runtimeId,
        lastUsedAt: Date.now()
      })
      onConnected()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      client.close()
      setConnecting(false)
    }
  }

  // Why: a deep-linked offer that reaches this screen either has mobile scope
  // or unknown legacy scope; run the same connect path to reject/probe it.
  const autoConnect = useEffectEvent(() => {
    if (parsedOffer || refusedOffer?.scope === 'mobile') {
      void connect()
    }
  })
  useEffect(() => {
    if (autoConnectAttempted.current || confirmReplacingSavedServer || !initialPairingInput) {
      return
    }
    autoConnectAttempted.current = true
    autoConnect()
  }, [confirmReplacingSavedServer, initialPairingInput])

  const clear = (): void => {
    if (!damagedEnvironment) {
      clearStoredWebRuntimeEnvironment()
    } else if (!clearStoredWebRuntimeEnvironmentIfUnchanged(damagedEnvironment)) {
      window.location.reload()
      return
    }
    setDamagedEnvironment(null)
    setPairingCode('')
    setError(null)
    refreshExistingEnvironment()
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
            onChange={(event) => setPairingCode(event.target.value)}
            placeholder={t('auto.web.WebConnect.27393856e4', 'orca://pair?code=...')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        {damagedEnvironment && (
          <div className="flex items-start gap-2 rounded-md border border-border bg-muted px-3 py-2 text-xs leading-5 text-foreground">
            <ShieldAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
            <p className="min-w-0 break-words">
              {t(
                'auto.web.WebConnect.savedPairingDamaged',
                'The saved pairing for "{{name}}" is damaged. Pair again with a new pairing URL from that server.',
                { name: damagedEnvironment.name }
              )}
            </p>
          </div>
        )}

        {replacedEnvironment && !refusedOffer && (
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

        {visibleError && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {visibleError}
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          {replacedEnvironment && !damagedEnvironment ? (
            <Button type="button" variant="outline" onClick={onConnected}>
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
            disabled={connecting || !parsedOffer}
            className="gap-2"
          >
            {connecting ? (
              <Loader2 size={15} className="animate-spin" aria-hidden />
            ) : (
              <Cable size={15} aria-hidden />
            )}
            {t('auto.web.WebConnect.b411ec0069', 'Connect')}
          </Button>
        </div>
      </div>
    </div>
  )
}
