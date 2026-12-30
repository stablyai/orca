// Who can ask, a page of the bot's Settings, as the desktop's BotWhoCanAskPage: the requests waiting,
// then each connector's people and Add people, then Keep only me. Each change that takes access away or
// gives it asks first.
import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { BOT_MAX_MEMBERS, botMemberSource, type BotMember } from '../../../../src/shared/bot-types'
import { newBotMembers } from '../../../../src/shared/bots/access/bot-access-request'
import {
  botMemberKey,
  type BotMemberChanges,
  type BotMemberTicks
} from '../../../../src/shared/bots/access/bot-member-ticks'
import { readBotMembersFull } from '../../../../src/shared/bots/access/bot-member-capacity'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import type { BotUpdateParams } from '../../../../src/shared/rpc-contract/bots-params'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { CONNECTOR_SOURCE_NAMES } from '../../../../src/shared/connectors/external-conversation-link'
import { ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import type { Translate } from '../../i18n/mobile-i18n'
import { getUiIntlLocale, intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botSharedApproves } from '../../../../src/shared/bots/access/bot-access-grant'
import type { PhoneAccessBot } from './bot-access-request-copy'
import { MobileBotAccessDecisionContent } from './MobileBotAccessDecision'
import {
  botUpdate,
  memberRemoval,
  removeEveryoneWhoCanAsk,
  type SheetBot
} from '../core/bot-sheet-operations'
import { MobileBotWhoCanAskPicker } from './MobileBotWhoCanAskPicker'
import type { RouteBot } from '../panel/use-route-bot'
import { useWhoCanAskConnectors } from '../connectors/use-who-can-ask-connectors'
import type { WhoCanAskConnector } from '../connectors/who-can-ask-connectors'
import { MobileAccessFixConfirm, MobileBotWhoCanAskEnd } from './MobileBotWhoCanAsk'
import {
  MobileWhoCanAskAddRow,
  MobileWhoCanAskOwnerRow,
  MobileWhoCanAskPersonRow,
  MobileWhoCanAskRequestRow,
  MobileWhoCanAskReview,
  WHO_FACE_INSET,
  whoCanAskName
} from './MobileWhoCanAskRows'
import type { BotAccessRequests } from './use-bot-access-requests'
import { mobileBotAccessCopy, mobileBotAccessNames } from './mobile-bot-access-copy'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'

/** One connector's list: its people and Add people. */
function ConnectorPeople(props: {
  connector: WhoCanAskConnector
  members: number
  locked: boolean
  /** Absent for a teammate: who may ask is the owner's to change. */
  onRemove?: (member: BotMember) => void
  onAdd: () => void
}) {
  const t = useMobileTranslation()
  const { connector, onRemove } = props
  const cap = Math.min(connector.max, BOT_MAX_MEMBERS - props.members + connector.listed.length)
  const capped = connector.search !== null && connector.listed.length >= cap
  const note = !onRemove
    ? null
    : connector.search
      ? capped
        ? t('bots.whoCanAsk.cap', '{{count}} people is the most here.', { count: cap })
        : null
      : connector.checking
        ? null
        : connector.notYet
  return (
    <View>
      <SectionHeader title={connector.title} />
      <ListGroup separatorInset={WHO_FACE_INSET}>
        {connector.listed.map((member) => (
          <MobileWhoCanAskPersonRow
            key={`${botMemberSource(member)}:${member.workspaceId ?? ''}:${member.id}`}
            member={member}
            busy={props.locked}
            onRemove={onRemove && (() => onRemove(member))}
          />
        ))}
        {/* A list kept only so its people can be removed offers no Add. */}
        {onRemove && (connector.search || connector.notYet) ? (
          <MobileWhoCanAskAddRow
            disabled={connector.search === null || props.locked}
            onPress={props.onAdd}
          />
        ) : null}
      </ListGroup>
      {note ? <SettingsNote>{note}</SettingsNote> : null}
    </View>
  )
}

export function MobileBotWhoCanAskPage(props: {
  bot: SheetBot & PhoneAccessBot
  client: RpcClient | null
  access: BotAccessRequests | null
  online: boolean
  /** A save is in flight, or the host is offline. */
  locked: boolean
  banner: ReactNode
  hostName: string
  /** One connector's list alone, from its row in Connectors. */
  only?: string
  routeBot: Pick<RouteBot, 'applyBot' | 'reads' | 'hostKey'>
  onBack: { label: string; onPress: () => void }
  save: (updates: BotUpdateParams['updates']) => Promise<boolean>
  setSaving: (saving: boolean) => void
  showToast: (message: string, durationMs?: number) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { bot, access, client } = props
  const { applyBot } = props.routeBot
  const [removing, setRemoving] = useState<BotMember | null>(null)
  const [granting, setGranting] = useState<ConnectorAccessRequest | null>(null)
  const [fixing, setFixing] = useState<'only-me' | 'ask-for-approval' | null>(null)
  // Add people, then the questions its changes ask; the ticks survive a Cancel on either.
  const [picking, setPicking] = useState<{
    key: string
    ticks: BotMemberTicks
    changes: BotMemberChanges
    asking: 'remove' | 'add' | null
  } | null>(null)
  const connectors = useWhoCanAskConnectors(client, bot, props.routeBot, props.hostName, t)
  const adding = picking
    ? connectors.find((entry) => entry.key === picking.key && !entry.off)
    : undefined
  // Its list went away (an org or workspace removed, or the app switched off meanwhile): nothing is left to add to.
  if (picking && !adding) {
    setPicking(null)
  }
  useBackClaim(
    removing || granting || fixing || picking
      ? () => {
          if (picking?.asking) {
            setPicking({ ...picking, asking: null })
          } else {
            setRemoving(null)
            setGranting(null)
            setFixing(null)
            setPicking(null)
          }
          return true
        }
      : null
  )

  // Picking people slides in over Who can ask.
  const levelNode = (): ReactNode => {
    if (picking && adding) {
      const add = async (
        connector: WhoCanAskConnector,
        { added: picked, removed }: BotMemberChanges
      ) => {
        if (!client) {
          return
        }
        props.setSaving(true)
        try {
          const updates = {
            addMembers: newBotMembers(bot.members, picked, {
              listed: () => connector.listed,
              stamp: connector.stamp
            }),
            ...(removed.length > 0 ? { removeMembers: removed.map(botMemberKey) } : {})
          }
          applyBot(
            botUpdate.interpret(
              await botUpdate.request(
                client,
                { botId: bot.id, updates },
                { failWhenDisconnected: true }
              )
            ).bot
          )
        } catch (error) {
          props.showToast(addFailedLine(error, picked, t), 2400)
        } finally {
          props.setSaving(false)
        }
      }
      const { added, removed } = picking.changes
      // A question's Cancel also runs after its confirm, which may have asked the next one by then.
      const backFrom = (asked: 'remove' | 'add') => () =>
        setPicking((open) => (open?.asking === asked ? { ...open, asking: null } : open))
      return picking.asking === 'remove' ? (
        <RemoveConfirm
          names={removed.map(whoCanAskName)}
          botName={bot.name}
          onCancel={backFrom('remove')}
          onConfirm={() => {
            if (added.length > 0) {
              setPicking({ ...picking, asking: 'add' })
              return
            }
            setPicking(null)
            void props.save({ removeMembers: removed.map(botMemberKey) })
          }}
        />
      ) : picking.asking === 'add' ? (
        // Adding anyone lets them drive the agent, and through it the computer, so it always asks first.
        <MobileBotAccessDecisionContent
          grant={{
            people: added.map((member) => ({
              id: member.id,
              name: member.name || member.id,
              ...(member.kind ? { [member.kind]: true as const } : {})
            })),
            connector: adding.kind,
            ...(adding.service ? { service: adding.service } : {}),
            workspace: adding.workspace,
            invited:
              adding.listed.some(
                (member) =>
                  member.kind === undefined && !removed.some((gone) => gone.id === member.id)
              ) || botSharedApproves(bot, adding.kind)
          }}
          bot={bot}
          onGrant={() => {
            setPicking(null)
            void add(adding, picking.changes)
          }}
          // Also called after Give access, which has closed the picker by then.
          onClose={backFrom('add')}
        />
      ) : (
        <MobileBotWhoCanAskPicker
          connector={adding}
          members={bot.members}
          initialTicks={picking.ticks}
          onCancel={() => setPicking(null)}
          onSave={(changes, ticks) =>
            setPicking({
              key: adding.key,
              ticks,
              changes,
              asking: changes.removed.length > 0 ? 'remove' : 'add'
            })
          }
        />
      )
    }

    if (removing) {
      return (
        <RemoveConfirm
          names={[whoCanAskName(removing)]}
          botName={bot.name}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const member = removing
            setRemoving(null)
            void props.save(memberRemoval(member))
          }}
        />
      )
    }

    const keepOnlyMe = async (host: RpcClient) => {
      props.setSaving(true)
      const failed = await removeEveryoneWhoCanAsk(host, bot, applyBot)
      props.setSaving(false)
      if (failed.length > 0) {
        props.showToast(
          mobileBotAccessCopy(t, 'fixOnlyMeFailed', {
            names: mobileBotAccessNames(t, failed, getUiIntlLocale())
          }),
          2400
        )
      }
    }
    if (fixing) {
      return (
        <MobileAccessFixConfirm
          fix={fixing}
          bot={bot}
          onCancel={() => setFixing(null)}
          onConfirm={() => {
            setFixing(null)
            if (fixing === 'ask-for-approval') {
              void props.save({ permissionMode: 'ask' })
            } else if (client) {
              void keepOnlyMe(client)
            }
          }}
        />
      )
    }

    // Any paired phone may grant, so it always asks first, as the desktop does.
    if (granting && access) {
      return (
        <MobileWhoCanAskReview
          request={granting}
          bot={bot}
          busy={access.deciding || !props.online}
          onDecide={(decision) => void access.decide(granting, decision)}
          onClose={() => setGranting(null)}
        />
      )
    }

    const canChange = !bot.shareViewer
    const requests = props.only || !canChange ? [] : (access?.requests ?? [])
    const shown = connectors.filter((entry) => !props.only || entry.key === props.only)
    const outdated = shown.filter((entry) => canChange && entry.needsUpdate)
    return (
      <>
        <SheetHeader title={t('bots.settings.whoCanAsk', 'Who can ask')} onBack={props.onBack} />
        {props.banner}
        {access && requests.length > 0 ? (
          <SettingsSection
            title={mobileBotAccessCopy(t, 'heading')}
            separatorInset={WHO_FACE_INSET}
          >
            {requests.map((request) => (
              <MobileWhoCanAskRequestRow
                key={request.requestId}
                request={request}
                busy={access.deciding || !props.online}
                onReview={() => setGranting(request)}
                onDecline={() => void access.decide(request, 'declined')}
              />
            ))}
          </SettingsSection>
        ) : null}
        {canChange ? null : (
          <>
            <ListGroup separatorInset={WHO_FACE_INSET}>
              <MobileWhoCanAskOwnerRow bot={bot} />
            </ListGroup>
            {shown.some((entry) => entry.listed.length > 0) ? null : (
              <SettingsNote>{t('bots.whoCanAsk.ownerOnly', 'Only the owner can ask')}</SettingsNote>
            )}
          </>
        )}
        {shown
          // One a teammate, or an older computer, can't add to is only its people.
          .filter((entry) => (canChange && !entry.needsUpdate) || entry.listed.length > 0)
          .map((connector) => (
            <ConnectorPeople
              key={connector.key}
              connector={connector}
              members={bot.members.length}
              locked={props.locked}
              onRemove={canChange ? setRemoving : undefined}
              onAdd={() =>
                setPicking({
                  key: connector.key,
                  ticks: new Map(),
                  changes: { added: [], removed: [] },
                  asking: null
                })
              }
            />
          ))}
        {outdated.length > 0 ? (
          <ListGroup style={{ marginTop: 16 }}>
            <HostUpdateNotice
              variant="row"
              feature={t('bots.whoCanAsk.needsUpdate', 'To add people from {{services}}', {
                services: mobileBotAccessNames(
                  t,
                  [
                    ...new Set(
                      outdated.map((entry) => entry.service ?? CONNECTOR_SOURCE_NAMES[entry.kind])
                    )
                  ],
                  intlLocale
                )
              })}
            />
          </ListGroup>
        ) : null}
        {props.only || !canChange ? null : (
          <MobileBotWhoCanAskEnd
            bot={bot}
            disabled={props.locked}
            onKeepOnlyMe={() => setFixing('only-me')}
            onAskForApproval={() => setFixing('ask-for-approval')}
          />
        )}
      </>
    )
  }
  return (
    <PushLevels
      level={picking && adding ? `pick:${picking.key}` : 'who'}
      depth={picking && adding ? 1 : 0}
    >
      {levelNode()}
    </PushLevels>
  )
}

function RemoveConfirm(props: {
  names: readonly string[]
  botName: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useMobileTranslation()
  const name = mobileBotAccessNames(t, props.names, intlLocaleFor(useMobileUiLocale()))
  return (
    <ConfirmContent
      title={t('bots.settings.removeConfirmTitle', 'Remove {{name}}?', { name })}
      message={t('bots.settings.removeConfirmMessage', '{{name}} can no longer ask {{botName}}.', {
        name,
        botName: props.botName
      })}
      confirmLabel={t('bots.settings.remove', 'Remove')}
      destructive
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    />
  )
}

/** Why an add saved nobody: past a limit, named as the desktop does, or simply who. */
function addFailedLine(error: unknown, picked: readonly BotMember[], t: Translate): string {
  const full = readBotMembersFull(error)
  if (!full) {
    return t('bots.whoCanAsk.addFailed', 'Couldn’t add {{names}}.', {
      names: mobileBotAccessNames(
        t,
        picked.map((member) => member.name || member.id),
        getUiIntlLocale()
      )
    })
  }
  const values = {
    names: mobileBotAccessNames(t, full.names, getUiIntlLocale()),
    count: full.limit
  }
  return full.scope === 'bot'
    ? t(
        'bots.whoCanAsk.fullBot',
        'Nobody was added: {{names}} would go past the {{count}} people a bot can have.',
        values
      )
    : t(
        'bots.whoCanAsk.fullWorkspace',
        'Nobody was added: {{names}} would go past the {{count}} people this workspace can have.',
        values
      )
}
