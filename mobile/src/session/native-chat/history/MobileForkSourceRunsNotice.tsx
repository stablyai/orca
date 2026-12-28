import { useCallback, useContext, useState } from 'react'
import * as z from 'zod'
import { Copy } from 'lucide-react-native'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../../components/list/ListGroup'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { RouteBackActiveContext } from '../../../navigation/route-shown'
import { useLastShownData } from '../../../query/use-last-shown-data'
import { SettingsNote } from '../../../settings/settings-screen-frame'
import { spacing } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

const sessionActiveRuns = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'chat.fork:sourceRuns',
    method: 'orchestration.sessionActiveRuns',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'source-runs',
      z.object({ runIds: z.array(z.string().min(1)), cliCommand: z.string().min(1) })
    )
  })
)

const copyRowsStyle = { marginTop: spacing.lg }

type MobileForkSourceRuns = { runIds: string[]; cliCommand: string }

/** The active Runs the forked chat still coordinates, or null when there are none to mention. */
async function readMobileForkSourceRuns(
  client: RpcClient,
  sourceSessionId: string
): Promise<MobileForkSourceRuns | null> {
  try {
    const source = sessionActiveRuns.interpret(
      await sessionActiveRuns.request(client, { sessionId: sourceSessionId })
    )
    return source.runIds.length > 0 ? source : null
  } catch {
    // Older hosts refuse phones this read; the fork itself worked, so nothing is said.
    return null
  }
}

/** Desktop's notice: a fork copies the conversation, never the Runs its source coordinates. */
function MobileForkSourceRunsNotice({
  source,
  onClose,
  showToast
}: {
  source: MobileForkSourceRuns | undefined
  onClose: () => void
  showToast: (message: string) => void
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const clipboard = useClipboardWriter()
  const [copyFailedFor, setCopyFailedFor] = useState<MobileForkSourceRuns | null>(null)
  // Kept through the sheet's close.
  const shown = useLastShownData(source, null)
  if (!shown) {
    return null
  }
  const { runIds } = shown
  const commandFor = (runId: string) => `${shown.cliCommand} orchestration run-use --id ${runId}`
  const copyCommand = (runId: string) => {
    setCopyFailedFor(null)
    void clipboard.writeText(commandFor(runId)).then(
      () => {
        onClose()
        showToast(t('common.copied', 'Copied'))
      },
      () => setCopyFailedFor(shown)
    )
  }
  return (
    <ConfirmModal
      visible={source !== undefined}
      title={t('chat.fork.sourceRuns', 'Workers still report to the original chat')}
      message={t(
        'chat.fork.sourceRunsDetail',
        'Worker questions and reports for {{runs}} stay there. To coordinate from the fork instead, ask it to run {{command}}. The fork then releases any other Run it coordinates.',
        {
          runs: runIds.join(', '),
          command: commandFor(runIds.length === 1 ? runIds[0]! : '<run_id>')
        }
      )}
      details={
        <>
          <ListGroup separatorInset={LIST_LEADING_INSET} style={copyRowsStyle}>
            {runIds.map((runId) => (
              <ListRow
                key={runId}
                title={t('chat.toolSheet.copyCommand', 'Copy command')}
                subtitle={runId}
                leading={<Copy size={16} color={colors.textSecondary} />}
                onPress={() => copyCommand(runId)}
              />
            ))}
          </ListGroup>
          {copyFailedFor === shown ? (
            <SettingsNote error>
              {t('host.updates.commandNotCopied', 'Couldn’t copy the command')}
            </SettingsNote>
          ) : null}
        </>
      }
      confirmLabel={t('common.close', 'Close')}
      cancelLabel={null}
      onCancel={onClose}
    />
  )
}

/** Held above the chat so a switch to a file tab keeps it, and by fork so it shows only over its own. */
export function useMobileForkSourceRunsNotice(
  activeSessionId: string | null,
  showToast: (message: string) => void
): {
  askSourceRuns: (client: RpcClient, sourceSessionId: string, forkSessionId: string) => void
  sheet: React.JSX.Element
} {
  // A covered screen stays mounted, and stays shown while the next one slides in.
  const routeOnTop = useContext(RouteBackActiveContext)
  const [runsByFork, setRunsByFork] = useState<Record<string, MobileForkSourceRuns | undefined>>({})
  const setRuns = useCallback(
    (forkSessionId: string, runs: MobileForkSourceRuns | undefined) =>
      setRunsByFork((current) => ({ ...current, [forkSessionId]: runs })),
    []
  )
  const askSourceRuns = useCallback(
    (client: RpcClient, sourceSessionId: string, forkSessionId: string) =>
      void readMobileForkSourceRuns(client, sourceSessionId).then(
        (runs) => runs && setRuns(forkSessionId, runs)
      ),
    [setRuns]
  )
  return {
    askSourceRuns,
    sheet: (
      <MobileForkSourceRunsNotice
        source={routeOnTop && activeSessionId ? runsByFork[activeSessionId] : undefined}
        onClose={() => activeSessionId && setRuns(activeSessionId, undefined)}
        showToast={showToast}
      />
    )
  }
}
