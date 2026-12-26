import { botA2aExecutionSupported } from '../../../../../shared/bots/bot-a2a-execution-policy'
import { useEffect, useState, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc, useStableBotRef, type BotRef } from '@/lib/bot-hosts'
import type { BotA2aStatus } from '../../../../../shared/bots/bot-a2a'
import { SettingsInsetGroup } from './BotSettingsRows'

type IssuedKey = { id: string; token: string }

export function BotA2aGroup({ bot }: { bot: BotRef & { agent: string } }): React.JSX.Element {
  const ref = useStableBotRef(bot)
  const t = useTranslate()
  const [status, setStatus] = useState<BotA2aStatus | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [description, setDescription] = useState('')
  const [clientName, setClientName] = useState('')
  const [issuedKey, setIssuedKey] = useState<IssuedKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  useEffect(() => {
    const current = ++generation.current
    setError(null)
    setBusy(false)
    setClientName('')
    setBaseUrl('')
    setDescription('')
    setStatus(null)
    setIssuedKey(null)
    void callBotRpc<BotA2aStatus>(ref, 'bots.a2a.status', { botId: ref.id })
      .then((value) => {
        if (generation.current === current) {
          setStatus(value)
        }
      })
      .catch((reason: unknown) => {
        if (generation.current === current) {
          setError(String(reason))
        }
      })
    return () => {
      generation.current = current + 1
    }
  }, [ref])
  const applyStatus = (value: BotA2aStatus) => {
    setStatus(value)
    setIssuedKey((key) => (value.clients.some((client) => client.id === key?.id) ? key : null))
  }
  const refresh = async () => {
    const current = generation.current
    setBusy(true)
    setError(null)
    try {
      const value = await callBotRpc<BotA2aStatus>(ref, 'bots.a2a.status', { botId: ref.id })
      if (generation.current === current) {
        applyStatus(value)
      }
    } catch (reason) {
      if (generation.current === current) {
        setError(String(reason))
      }
    }
    if (generation.current === current) {
      setBusy(false)
    }
  }
  const change = async (
    method:
      | 'bots.a2a.publish'
      | 'bots.a2a.unpublish'
      | 'bots.a2a.createClient'
      | 'bots.a2a.revokeClient',
    params: Record<string, string> = {}
  ) => {
    const current = generation.current
    setBusy(true)
    setError(null)
    try {
      const result = await callBotRpc<Partial<IssuedKey>>(ref, method, { botId: ref.id, ...params })
      if (generation.current !== current) {
        return
      }
      if (result.id && result.token) {
        setIssuedKey({ id: result.id, token: result.token })
        setClientName('')
      } else if (method === 'bots.a2a.unpublish') {
        setIssuedKey(null)
      } else if (method === 'bots.a2a.revokeClient') {
        setIssuedKey((key) => (key?.id === params.clientId ? null : key))
      }
      const value = await callBotRpc<BotA2aStatus>(ref, 'bots.a2a.status', { botId: ref.id })
      if (generation.current === current) {
        applyStatus(value)
      }
    } catch (reason) {
      if (generation.current === current) {
        setError(String(reason))
      }
    }
    if (generation.current === current) {
      setBusy(false)
    }
  }
  return (
    <SettingsInsetGroup
      title={t('bots.a2a.title', 'A2A clients')}
      foot={t(
        'bots.a2a.scope',
        'External clients receive replies from this bot using only its public description and their conversation. Tools, files, shared memory and other chats are unavailable. The bot uses its configured runtime without fallback. Unpublishing revokes every key and context.'
      )}
    >
      <SecuritySurface>
        <div className="flex flex-col gap-3 p-3 text-sm">
          {!botA2aExecutionSupported(bot.agent) ? (
            <p className="text-muted-foreground">
              {t(
                'bots.a2a.unsupported',
                'The current runtime cannot enforce this publication’s reply-only limits. Discovery and key management remain available, but execution is refused until a supported runtime is configured.'
              )}
            </p>
          ) : null}
          {error ? (
            <>
              <p role="alert" className="text-destructive">
                {error}
              </p>
              <Button variant="outline" disabled={busy} onClick={() => void refresh()}>
                {t('bots.a2a.retry', 'Retry')}
              </Button>
            </>
          ) : null}
          {status?.discoveryUrl ? (
            <>
              <Label htmlFor="bot-a2a-discovery">{t('bots.a2a.discovery', 'Discovery URL')}</Label>
              <Input
                id="bot-a2a-discovery"
                readOnly
                value={status.discoveryUrl}
                onFocus={(event) => event.target.select()}
              />
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void change('bots.a2a.unpublish')}
              >
                {t('bots.a2a.unpublish', 'Unpublish')}
              </Button>
              {status.clients.map((client) => (
                <div key={client.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{client.name}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void change('bots.a2a.revokeClient', { clientId: client.id })}
                  >
                    {t('bots.a2a.revoke', 'Revoke key')}
                  </Button>
                </div>
              ))}
              <form
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  void change('bots.a2a.createClient', { name: clientName })
                }}
              >
                <Label htmlFor="bot-a2a-client">{t('bots.a2a.clientName', 'Client name')}</Label>
                <Input
                  id="bot-a2a-client"
                  value={clientName}
                  maxLength={80}
                  onChange={(event) => setClientName(event.target.value)}
                />
                <Button type="submit" variant="outline" disabled={busy || !clientName.trim()}>
                  {t('bots.a2a.createKey', 'Create client key')}
                </Button>
              </form>
              {issuedKey ? (
                <>
                  <Label htmlFor="bot-a2a-token">
                    {t('bots.a2a.keyOnce', 'Copy this key now. It is shown only once.')}
                  </Label>
                  <Input
                    id="bot-a2a-token"
                    readOnly
                    value={issuedKey.token}
                    onFocus={(event) => event.target.select()}
                    autoComplete="off"
                  />
                </>
              ) : null}
            </>
          ) : status ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                void change('bots.a2a.publish', { baseUrl, description })
              }}
            >
              <p className="text-muted-foreground">
                {t(
                  'bots.a2a.network',
                  'Use the HTTPS address that routes to this host’s Orca listener. Publishing does not set up a tunnel or open a firewall.'
                )}
              </p>
              <Label htmlFor="bot-a2a-origin">{t('bots.a2a.origin', 'Public HTTPS origin')}</Label>
              <Input
                id="bot-a2a-origin"
                placeholder={t('bots.a2a.originPlaceholder', 'https://agent.example.com')}
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
              <Label htmlFor="bot-a2a-description">
                {t('bots.a2a.description', 'Public description and instructions')}
              </Label>
              <Input
                id="bot-a2a-description"
                value={description}
                maxLength={1000}
                onChange={(event) => setDescription(event.target.value)}
              />
              <Button
                type="submit"
                disabled={!status || busy || !baseUrl.trim() || !description.trim()}
              >
                {t('bots.a2a.publish', 'Publish for A2A clients')}
              </Button>
            </form>
          ) : null}
        </div>
      </SecuritySurface>
    </SettingsInsetGroup>
  )
}
