// "Applies to new sessions" toast after a host MCP change, with a Restart action for idle stale terminals.
import type { Translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { mcpSessionsRestart, mcpSessionsStaleRead } from './mcp-server-operations'

export type McpToastAction = { label: string; onPress: () => void }

export async function showMcpAppliesToast(args: {
  client: RpcClient | null
  run: <T>(work: (client: RpcClient) => Promise<T>) => Promise<T | null>
  showToast: (message: string, action?: McpToastAction) => void
  t: Translate
}): Promise<void> {
  const { client, run, showToast, t } = args
  const applies = t('mcpServers.appliesToNew', 'Applies to new sessions')
  const stale = client
    ? await mcpSessionsStaleRead
        .request(client, {})
        .then((reply) => mcpSessionsStaleRead.interpret(reply))
        // A host without the count yet says it applies, with nothing to restart.
        .catch(() => null)
    : null
  const restartable = stale?.restartable ?? 0
  const busy = stale?.busy ?? 0
  if (!stale || (restartable === 0 && busy === 0)) {
    showToast(applies)
    return
  }
  if (restartable === 0) {
    showToast(
      t('mcpServers.appliesBusy', 'Applies to new sessions · {{count}} busy sessions', {
        count: busy,
        defaultValue_one: 'Applies to new sessions · {{count}} busy session'
      })
    )
    return
  }
  // The count is from this check; the host picks whichever sessions are eligible when Restart is tapped.
  const toastMessage =
    busy > 0
      ? t(
          'mcpServers.restartOfferLastCheckWithBusy',
          'Applies to new sessions · {{count}} busy. When you tap Restart, any session eligible then may restart. The count may change.',
          { count: busy }
        )
      : t(
          'mcpServers.restartOfferLastCheck',
          'Applies to new sessions. When you tap Restart, any session eligible then may restart. The count may change.'
        )
  showToast(toastMessage, {
    label: t('mcpServers.restartSessions', 'Restart ({{count}} at last check)', {
      count: restartable
    }),
    onPress: () =>
      void run(async (live) => {
        const done = mcpSessionsRestart.interpret(
          await mcpSessionsRestart.request(live, {}, { failWhenDisconnected: true })
        )
        if (done.restarted === 0) {
          showToast(
            done.skipped > 0
              ? t(
                  'mcpServers.restartSkippedOnly',
                  'Couldn’t restart {{count}} sessions (busy or closed)',
                  {
                    count: done.skipped,
                    defaultValue_one: 'Couldn’t restart {{count}} session (busy or closed)'
                  }
                )
              : t('mcpServers.restartNoneLeft', 'No sessions needed a restart')
          )
          return
        }
        if (done.skipped > 0) {
          showToast(
            t(
              'mcpServers.restartedWithSkipped',
              'Restarted {{count}} sessions · {{skipped}} skipped',
              {
                count: done.restarted,
                skipped: done.skipped,
                defaultValue_one: 'Restarted {{count}} session · {{skipped}} skipped'
              }
            )
          )
          return
        }
        showToast(
          t('mcpServers.restarted', 'Restarted {{count}} sessions', {
            count: done.restarted,
            defaultValue_one: 'Restarted {{count}} session'
          })
        )
      })
  })
}
