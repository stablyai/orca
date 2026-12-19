// A gone (or unreachable) fleet host's bots as the paired coordinator kept them: each bot's purpose,
// automations and recent runs, read-only, to move back into use or delete.
import { useCallback, useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { Laptop, Server } from 'lucide-react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { ListGroup, SectionHeader } from '../components/list/ListGroup'
import { ListRow } from '../components/list/ListRow'
import { ActionSheetModal, type ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { SettingsNote } from '../settings/settings-screen-frame'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { spacing } from '../theme/mobile-theme'
import { useRunsOnChoices } from '../fleet/mobile-runs-on'
import { tuiAgentDisplayName } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { BotCreateParams } from '../../../src/shared/rpc-contract/bots-params'
import {
  hostBotCopyCreateParams,
  hostBotCopyRunOutcome,
  type HostBotCopy,
  type HostBotCopyRun
} from '../../../src/shared/bots/host-bot-copy'
import {
  hostBotCopiesRead,
  hostBotCopyDelete,
  hostBotCopyRevive,
  readHostBotCopies
} from './host-bot-copy-operations'

type Translate = ReturnType<typeof useMobileTranslation>

type MoveTarget = { to: string | null; label: string }

function formatWhen(at: number): string {
  return at > 0
    ? new Date(at).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      })
    : ''
}

function runOutcome(run: HostBotCopyRun, t: Translate): string {
  switch (hostBotCopyRunOutcome(run.status)) {
    case 'done':
      return t('bots.hostHistory.runDone', 'Done')
    case 'failed':
      return t('bots.hostHistory.runFailed', 'Failed')
    case 'skipped':
      return t('bots.hostHistory.runSkipped', 'Skipped')
    case 'unfinished':
      return t('bots.hostHistory.runUnfinished', 'Didn’t finish')
  }
}

function useHostBotCopies(client: RpcClient | null, environmentId: string | null) {
  const [bots, setBots] = useState<HostBotCopy[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!client || !environmentId) {
      return
    }
    let live = true
    hostBotCopiesRead
      .request(client, { environmentId })
      .then((reply) => {
        if (!live) {
          return
        }
        const hosts = readHostBotCopies(hostBotCopiesRead.interpret(reply))
        setBots(hosts.find((host) => host.environmentId === environmentId)?.bots ?? [])
        setError(null)
      })
      .catch((failure: unknown) => {
        if (live) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      })
    return () => {
      live = false
    }
  }, [client, environmentId, revision])
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  return { bots, error, reload }
}

function SeedPreview({ params, t }: { params: BotCreateParams; t: Translate }) {
  const lines = [
    `${t('bots.hostHistory.seedName', 'Name')}: ${params.name ?? ''}`,
    ...(params.seed
      ? [`${t('bots.hostHistory.seedPurpose', 'Purpose')}: ${params.seed.purpose}`]
      : []),
    ...(params.seed?.automations ?? []).map(
      (line) => `${t('bots.hostHistory.seedAutomation', 'Offers to set up')}: ${line}`
    )
  ]
  return <SettingsNote>{lines.join('\n')}</SettingsNote>
}

function BotDetail(props: {
  copy: HostBotCopy
  t: Translate
  busy: boolean
  onMove: () => void
  onDelete: () => void
}) {
  const { copy, t } = props
  const { definition } = copy
  return (
    <>
      {definition.specialty ? <SettingsNote>{definition.specialty}</SettingsNote> : null}
      {definition.automations.length > 0 ? (
        <>
          <SectionHeader title={t('bots.hostHistory.automations', 'Automations')} />
          <ListGroup>
            {definition.automations.map((automation) => (
              <ListRow
                key={automation.id}
                title={automation.name}
                value={
                  automation.rrule === null
                    ? t('bots.hostHistory.onEvents', 'On events')
                    : automation.enabled
                      ? t('bots.hostHistory.scheduled', 'Scheduled')
                      : t('bots.hostHistory.off', 'Off')
                }
              />
            ))}
          </ListGroup>
        </>
      ) : null}
      <SectionHeader title={t('bots.hostHistory.runs', 'Recent runs')} />
      {copy.runs.length > 0 ? (
        <ListGroup>
          {copy.runs.map((run) => (
            <ListRow
              key={run.id}
              title={run.title}
              subtitle={[formatWhen(run.at), run.summary ?? run.error].filter(Boolean).join('\n')}
              subtitleLines={4}
              value={runOutcome(run, t)}
            />
          ))}
        </ListGroup>
      ) : (
        <SettingsNote>
          {copy.complete
            ? t('bots.hostHistory.noRuns', 'No runs were kept.')
            : t('bots.hostHistory.olderHost', 'This host’s Orca was too old to share its runs.')}
        </SettingsNote>
      )}
      <View style={{ padding: spacing.lg, gap: spacing.md }}>
        <SheetPrimaryButton
          label={t('bots.hostHistory.moveToMenu', 'Move to…')}
          busy={props.busy}
          disabled={props.busy}
          onPress={props.onMove}
        />
      </View>
      <ListGroup>
        <ListRow
          title={t('bots.hostHistory.delete', 'Delete')}
          destructive
          onPress={props.busy ? undefined : props.onDelete}
        />
      </ListGroup>
    </>
  )
}

/** Opened from the Bots section's Manage for a host that is gone or can't be reached: the bots the
 *  paired coordinator kept of it, read through `client` or else the paired host `pairedHostId`.
 *  `host` null keeps it closed. */
export function MobileHostBotHistorySheet(props: {
  host: { environmentId: string; name: string } | null
  client?: RpcClient | null
  pairedHostId?: string
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const paired = useHostClient(props.client === undefined ? props.pairedHostId : undefined)
  const client = props.client === undefined ? paired.client : props.client
  const environmentId = props.host?.environmentId ?? null
  const { bots, error, reload } = useHostBotCopies(client, environmentId)
  const choices = useRunsOnChoices(environmentId ? client : null)
  const [openBotId, setOpenBotId] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmingMove, setConfirmingMove] = useState<MoveTarget | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const open = bots?.find((copy) => copy.botId === openBotId) ?? null
  const close = () => {
    setOpenBotId(null)
    setActionError(null)
    props.onClose()
  }
  const targets: MoveTarget[] = [
    { to: null, label: t('bots.hostHistory.thisComputer', 'This computer') },
    ...(choices ?? []).flatMap((choice) =>
      choice.kind === 'host' && !choice.missing && choice.on
        ? [{ to: choice.on, label: choice.name ?? choice.on }]
        : []
    )
  ]
  const settle = (failure: unknown) => {
    setBusy(false)
    if (failure) {
      setActionError(failure instanceof Error ? failure.message : String(failure))
      return
    }
    setOpenBotId(null)
    reload()
  }
  const move = (copy: HostBotCopy, target: MoveTarget) => {
    if (!client) {
      return
    }
    setBusy(true)
    setActionError(null)
    hostBotCopyRevive
      .request(client, {
        environmentId: copy.environmentId,
        botId: copy.botId,
        ...(target.to ? { to: target.to } : {})
      })
      .then((reply) => {
        hostBotCopyRevive.interpret(reply)
        settle(null)
      })
      .catch(settle)
  }
  const remove = (copy: HostBotCopy) => {
    if (!client) {
      return
    }
    setBusy(true)
    setActionError(null)
    hostBotCopyDelete
      .request(client, { environmentId: copy.environmentId, botId: copy.botId })
      .then((reply) => {
        hostBotCopyDelete.interpret(reply)
        settle(null)
      })
      .catch(settle)
  }
  const moveActions: ActionSheetAction[] = open
    ? targets.map((target) => ({
        id: target.to ?? 'here',
        label: target.label,
        icon: target.to ? Server : Laptop,
        closeBeforePress: true,
        onPress: () => setConfirmingMove(target)
      }))
    : []
  const hostName = props.host?.name ?? ''
  // Exactly what the coordinator seeds, from the gone host's cleaned text.
  const seeded = open ? hostBotCopyCreateParams(open) : null
  return (
    <BottomDrawer visible={props.host !== null} onClose={close}>
      {open ? (
        <SheetHeader
          title={open.definition.name}
          subtitle={tuiAgentDisplayName(open.definition.agent) ?? open.definition.agent}
          onBack={{ label: hostName, onPress: () => setOpenBotId(null) }}
        />
      ) : (
        <SheetHeader
          title={t('bots.hostHistory.mobileTitle', 'Bots kept from {{host}}', { host: hostName })}
          onClose={close}
        />
      )}
      <ScrollView>
        {actionError ? <SettingsNote error>{actionError}</SettingsNote> : null}
        {open ? (
          <BotDetail
            copy={open}
            t={t}
            busy={busy}
            onMove={() => setPicking(true)}
            onDelete={() => setDeleting(true)}
          />
        ) : error ? (
          <SettingsNote error>
            {t('bots.hostHistory.readFailed', 'Couldn’t read the kept bots.')}
          </SettingsNote>
        ) : bots === null ? null : bots.length === 0 ? (
          <SettingsNote>
            {t('bots.hostHistory.mobileEmpty', 'Orca kept no bots of {{host}}.', {
              host: hostName
            })}
          </SettingsNote>
        ) : (
          <>
            <SettingsNote>
              {t(
                'bots.hostHistory.mobileDescription',
                'Orca kept each bot’s purpose, automations and recent runs. Move a bot to use it again.'
              )}
            </SettingsNote>
            <ListGroup>
              {bots.map((copy) => (
                <ListRow
                  key={copy.botId}
                  title={copy.definition.name}
                  subtitle={
                    copy.definition.specialty ??
                    tuiAgentDisplayName(copy.definition.agent) ??
                    undefined
                  }
                  navigates
                  onPress={() => setOpenBotId(copy.botId)}
                />
              ))}
            </ListGroup>
          </>
        )}
      </ScrollView>
      <ActionSheetModal
        visible={picking}
        centeredTitle
        title={t('bots.hostHistory.moveTo', 'Move to')}
        actions={moveActions}
        onClose={() => setPicking(false)}
      />
      <ConfirmModal
        visible={confirmingMove !== null && open !== null}
        title={
          confirmingMove?.to === null
            ? t('bots.hostHistory.moveHereTitle', 'Make {{bot}} on this computer?', {
                bot: seeded?.name ?? ''
              })
            : t('bots.hostHistory.moveTitle', 'Make {{bot}} on {{place}}?', {
                bot: seeded?.name ?? '',
                place: confirmingMove?.label ?? ''
              })
        }
        message={t(
          'bots.hostHistory.moveDescription',
          'A new bot starts with this, and its first chat runs right away.'
        )}
        details={seeded ? <SeedPreview params={seeded} t={t} /> : null}
        confirmLabel={t('bots.hostHistory.moveConfirm', 'Make bot')}
        onConfirm={() => {
          const target = confirmingMove
          setConfirmingMove(null)
          if (open && target) {
            move(open, target)
          }
        }}
        onCancel={() => setConfirmingMove(null)}
      />
      <ConfirmModal
        visible={deleting && open !== null}
        title={t('bots.hostHistory.deleteTitle', 'Delete {{bot}}?', {
          bot: open?.definition.name ?? ''
        })}
        message={t(
          'bots.hostHistory.mobileDeleteMessage',
          'Its purpose, automations and kept runs are deleted from the coordinator.'
        )}
        confirmLabel={t('bots.hostHistory.deleteConfirm', 'Delete bot')}
        destructive
        onConfirm={() => {
          setDeleting(false)
          if (open) {
            remove(open)
          }
        }}
        onCancel={() => setDeleting(false)}
      />
    </BottomDrawer>
  )
}
