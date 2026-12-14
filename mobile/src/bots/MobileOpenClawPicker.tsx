import { useEffect, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { readGatewayAgents } from './new-bot-host-reads'

type Discovery = { client: RpcClient | null; computerId: string | null }

export function useMobileOpenClawPicker(
  client: RpcClient | null,
  computerId: string | null,
  visible: boolean,
  open: () => void,
  close: () => void
) {
  const t = useMobileTranslation()
  // A selection belongs to one discovery, even if the owner returns to the same computer.
  const [request, setRequest] = useState<Discovery>({ client, computerId })
  const [answer, setAnswer] = useState<{
    request: Discovery
    ids: string[] | null
    selected?: string
  }>()
  if (request.client !== client || request.computerId !== computerId) {
    setRequest({ client, computerId })
  }
  useEffect(() => {
    if (!request.client) {
      return
    }
    let live = true
    void readGatewayAgents(request.client)
      .catch(() => null)
      .then((ids) => {
        if (live) {
          setAnswer({ request, ids })
        }
      })
    return () => {
      live = false
    }
  }, [request])
  const current = answer?.request === request ? answer : undefined
  const ids = current?.ids
  const title = t('bots.openclaw.agent', 'OpenClaw agent')
  const workspace = t(
    'bots.openclaw.workspace',
    'Uses this agent’s Gateway workspace, model, tools and permissions, not the selected project. The agent is fixed for this bot.'
  )
  const problem =
    ids === null
      ? t(
          'bots.openclaw.discoveryFailed',
          'Couldn’t load OpenClaw agents. Check the Gateway connection and try again.'
        )
      : ids?.length === 0
        ? t('bots.openclaw.empty', 'No OpenClaw agents found on this host')
        : null
  const retry = () => setRequest({ client, computerId })
  return {
    selected: current?.selected,
    row: (
      <ListRow
        key="gateway"
        title={title}
        value={
          problem
            ? t('settings.bots.retry', 'Retry')
            : ids === undefined
              ? t('bots.openclaw.loading', 'Finding OpenClaw agents…')
              : (current?.selected ?? t('bots.openclaw.choose', 'Choose an OpenClaw agent'))
        }
        busy={ids === undefined}
        picker={!!ids?.length}
        onPress={problem ? retry : open}
      />
    ),
    note: <SettingsNote error={!!problem}>{problem ?? workspace}</SettingsNote>,
    sheet: (
      <ActionSheetModal
        visible={visible && !!client}
        title={title}
        message={problem ?? workspace}
        onClose={close}
        actions={(ids ?? []).map((id) => ({
          id,
          label: id,
          checked: id === current?.selected,
          onPress: () =>
            setAnswer((previous) =>
              previous?.request === request ? { ...previous, selected: id } : previous
            )
        }))}
      />
    )
  }
}
