import { useEffect, useState } from 'react'
import { createMcpAppRefresh } from '../../../../../shared/native-chat/mcp-apps/mcp-app-refresh'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { inspectMcpAppContext, type McpAppRow } from './mcp-app-requests'

export function McpAppContextControl({
  row,
  revision
}: {
  row: McpAppRow
  revision: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    if (removing) {
      return
    }
    const reader = createMcpAppRefresh()
    const refresh = async () => {
      try {
        const next = await inspectMcpAppContext(row)
        if (!reader.active) {
          return
        }
        setText(next)
        setFailed(false)
        if (next) {
          reader.schedule(refresh, 3000)
        }
      } catch {
        if (reader.active && revision > 0) {
          setFailed(true)
        }
      }
    }
    void refresh()
    return reader.dispose
  }, [revision, row, removing])
  if (!text && !failed) {
    return null
  }
  return (
    <div className="flex w-full flex-wrap items-center gap-1 text-xs text-chat-foreground-faint">
      {failed ? (
        <span role="alert">
          {t('components.native-chat.mcpApp.contextError', 'Could not update app context')}
        </span>
      ) : null}
      {text ? (
        <>
          <Button variant="ghost" size="xs" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t('components.native-chat.mcpApp.context', 'Context for next message')}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={removing}
            onClick={() => {
              setRemoving(true)
              void inspectMcpAppContext(row, text)
                .then(setText, () => setFailed(true))
                .finally(() => setRemoving(false))
            }}
          >
            {t('components.native-chat.mcpApp.remove', 'Remove')}
          </Button>
          {open ? (
            <pre className="max-h-40 w-full scrollbar-sleek overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs">
              {text}
            </pre>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
