// @protected-copy: show what an app will send to the agent and whether removal succeeded.
import { useEffect, useState } from 'react'
import { createMcpAppRefresh } from '../../../../../shared/native-chat/mcp-apps/mcp-app-refresh'
import type { PendingMcpAppContext } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import { useNativeChatPaneVisible } from '../pane/ownership/native-chat-pane-lifetime'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { inspectMcpAppContext, type McpAppRow } from './mcp-app-requests'

type ReadFailure = 'unsupported' | 'read' | null

function observeContext(
  row: McpAppRow,
  setEntry: (entry: PendingMcpAppContext | null) => void,
  setFailure: (failure: ReadFailure) => void
): () => void {
  const reader = createMcpAppRefresh()
  let failures = 0
  const refresh = async () => {
    try {
      const next = await inspectMcpAppContext(row)
      if (!reader.active) {
        return
      }
      if (next === 'unsupported') {
        setEntry(null)
        setFailure('unsupported')
        return
      }
      if (next === 'not-removed') {
        throw new Error('Unexpected removal response.')
      }
      failures = 0
      setEntry(next)
      setFailure(null)
      // Other panes can publish context without changing this row.
      reader.schedule(refresh, next ? 3000 : 15000)
    } catch {
      if (reader.active) {
        setEntry(null)
        setFailure('read')
        if (failures < 3) {
          reader.schedule(refresh, 1000 * 2 ** failures++)
        }
      }
    }
  }
  void refresh()
  return reader.dispose
}

export function McpAppContextControl({
  row,
  revision
}: {
  row: McpAppRow
  revision: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const visible = useNativeChatPaneVisible()
  const [entry, setEntry] = useState<PendingMcpAppContext | null>(null)
  const [failure, setFailure] = useState<ReadFailure>(null)
  const [retry, setRetry] = useState(0)
  const [notRemoved, setNotRemoved] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const open = entry?.id === openId
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    if (removing || !visible) {
      return
    }
    return observeContext(row, setEntry, setFailure)
  }, [revision, row, removing, retry, visible])
  if (!entry && !failure && !notRemoved) {
    return null
  }
  return (
    <div className="flex w-full flex-wrap items-center gap-1 text-xs text-chat-foreground-faint">
      {failure ? (
        <>
          <span role="alert">
            {failure === 'unsupported'
              ? t(
                  'components.native-chat.mcpApp.contextUnsupported',
                  'Update the Orca host to review or remove app context.'
                )
              : t(
                  'components.native-chat.mcpApp.contextError',
                  'Could not update app context. Pending context may still be sent with your next message.'
                )}
          </span>
          <Button variant="ghost" size="xs" onClick={() => setRetry((n) => n + 1)}>
            {t('components.native-chat.mcpApp.retry', 'Try again')}
          </Button>
        </>
      ) : null}
      {notRemoved ? (
        <>
          <span role="alert">
            {t(
              'components.native-chat.mcpApp.contextNotRemoved',
              'Removal not confirmed. The context may have changed or already gone to the agent.'
            )}
          </span>
          <Button variant="ghost" size="xs" onClick={() => setNotRemoved(false)}>
            {t('components.native-chat.mcpApp.dismiss', 'Dismiss')}
          </Button>
        </>
      ) : null}
      {entry ? (
        <>
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={open}
            onClick={() => setOpenId(open ? null : entry.id)}
          >
            {t('components.native-chat.mcpApp.context', 'Context for next message')}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={removing || entry.inFlight || !!failure}
            onClick={async () => {
              setRemoving(true)
              try {
                const result = await inspectMcpAppContext(row, entry.id)
                setNotRemoved(result !== null)
                if (result === null) {
                  setEntry(null)
                  setOpenId(null)
                }
              } catch {
                setNotRemoved(true)
              }
              setRemoving(false)
            }}
          >
            {entry.inFlight
              ? t('components.native-chat.mcpApp.contextSending', 'Sending context')
              : t('components.native-chat.mcpApp.remove', 'Remove')}
          </Button>
          {open ? (
            <pre className="max-h-40 w-full scrollbar-sleek overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs">
              {entry.text}
            </pre>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
