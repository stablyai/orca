import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { appStoreActions } from '@/store/actions'

/** Offers the Linear MCP server already set up in Claude Code, in place of an API key. */
export function ClaudeLinearConnect({
  onConnected
}: {
  onConnected: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleConnect = async (): Promise<void> => {
    setConnecting(true)
    setError(null)
    const result = await appStoreActions.connectLinear({ viaClaude: true })
    if (result.ok) {
      onConnected()
    }
    if (mountedRef.current) {
      setConnecting(false)
      setError(result.ok ? null : taskProviderErrorMessage(result))
    }
  }

  return (
    <div className="mt-3 flex flex-col items-center gap-2">
      <Button variant="outline" disabled={connecting} onClick={() => void handleConnect()}>
        {connecting ? <LoaderCircle className="size-4 animate-spin" /> : null}
        {connecting
          ? t('taskProviders.linear.claudeConnecting', 'Checking Claude Code...')
          : t('taskProviders.linear.claudeConnect', 'Use Claude Code’s connection')}
      </Button>
      <p className="max-w-sm text-xs text-muted-foreground">
        {t(
          'taskProviders.linear.claudeConnectHint',
          'Uses the Linear MCP server set up in Claude Code, so no API key is needed. You can read issues, projects and views, but not change them.'
        )}
      </p>
      {error ? (
        <p role="alert" className="max-w-sm text-xs text-destructive wrap-anywhere">
          {error}
        </p>
      ) : null}
    </div>
  )
}
