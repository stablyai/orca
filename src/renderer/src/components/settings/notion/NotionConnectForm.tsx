import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { notionConnect } from '@/runtime/notion/runtime-notion-client'
import { useTranslate } from '@/i18n/use-translate'

// Outside the component because React Compiler rejects try/finally and throw handling there.
async function requestNotionConnect(
  target: RuntimeClientTarget,
  token: string,
  organisationId: string | undefined
): Promise<string | null> {
  try {
    const result = await notionConnect(target, token, organisationId)
    return result.ok ? null : result.error
  } catch (caught) {
    return caught instanceof Error ? caught.message : String(caught)
  }
}

export function NotionConnectForm({
  target,
  organisationId
}: {
  target: RuntimeClientTarget
  organisationId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [token, setToken] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = t('components.NotionConnectForm.token', 'Integration token')

  const connect = async (): Promise<void> => {
    setConnecting(true)
    setError(null)
    setError(await requestNotionConnect(target, token.trim(), organisationId))
    setConnecting(false)
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        void connect()
      }}
    >
      <div className="flex gap-2">
        <Input
          type="password"
          autoComplete="off"
          aria-label={label}
          placeholder={label}
          value={token}
          onChange={(event) => setToken(event.target.value)}
          className="max-w-sm"
        />
        <Button type="submit" size="sm" disabled={connecting || token.trim() === ''}>
          {connecting ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('components.NotionConnectForm.connect', 'Connect')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  )
}
