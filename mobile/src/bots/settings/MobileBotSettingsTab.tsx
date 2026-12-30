import { useMemo, useState, type ReactNode } from 'react'
import { useHostUpdateToast } from '../../host-update-notice/HostUpdateNotice'
import {
  BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY,
  BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY
} from '../../../../src/shared/bot-runtime-capabilities'
import {
  applyBotUpdates,
  type BotUpdateParams
} from '../../../../src/shared/rpc-contract/bots-params'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '../../../../src/shared/worktree/removal/removal'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError, triggerMediumImpact } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botAvatarUpload, botDelete, botUpdate, type SheetBot } from '../core/bot-sheet-operations'
import { MobileBotSettingsOffline } from './MobileBotSettingsOffline'
import { phoneAccessHost } from '../access/bot-access-request-copy'
import type { BotAccessRequests } from '../access/use-bot-access-requests'
import type { RouteBot } from '../panel/use-route-bot'
import { readConnectionStatusProbe } from '../../transport/connection/runtime-status-probe'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useBackClaim } from '../../navigation/use-back-claim'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import {
  MobileBotSettingsRoot,
  MobileBotStalePage,
  type BotSettingsTarget,
  type SettingsFeature,
  type SettingsRootPage
} from './MobileBotSettingsRoot'
import { MobileBotPermissionsPage } from './MobileBotPermissionsPage'
import { MobileBotIdentityPage } from './MobileBotIdentityPage'
import { MobileBotAgentPage } from './MobileBotAgentPage'
import { MobileBotComputerPage } from './MobileBotComputerPage'
import { MobileBotWhoCanAskPage } from '../access/MobileBotWhoCanAskPage'
import { ensureBotHomeChat } from '../core/host-bots-read'
import { useMobileBotConnectorSettings } from '../connectors/MobileBotConnectors'
import { useBotSoulMemorySkills } from '../soul-memory/use-bot-soul-memory-skills'
import { useMobileBotSharingSettings } from '../sharing/MobileBotSharing'
import { useBotSharedFromSettings } from '../sharing/MobileBotSharedFrom'
import { botSaveErrorMessage } from '../core/mobile-bot-sheet-copy'
import { botFailureMessage } from '../core/bot-failure-message'
import { useBotScheduleSettings } from './MobileBotScheduleSettings'
import { whoCanAskLine } from './bot-settings-lines'
import { DrillRow } from '../../host-screen/workspace-options/workspace-option-rows'

/** Pages that claim Back themselves, for the pages they open. */
const OWN_BACK: readonly SettingsRootPage[] = ['tools', 'look-around', 'tidy-up', 'original']

/** The bot as its host will save it; the phone's copy lacks what the save itself never reads. */
const withUpdates = (bot: SheetBot, updates: BotUpdateParams['updates']): SheetBot =>
  applyBotUpdates(
    {
      ...bot,
      hostId: 'local',
      createdAt: bot.createdAt ?? 0,
      updatedAt: bot.updatedAt ?? 0
    },
    updates
  )

/** Plain switches and picks. Another agent, a connector or a person has the page held until the host has it. */
const DRAWN_AT_ONCE: ReadonlySet<string> = new Set<keyof BotUpdateParams['updates']>([
  'paused',
  'notifications',
  'itemsStale',
  'permissionMode',
  'codeWork',
  'questions',
  'lookAround',
  'tidyUp'
])

/** The bot's Settings, as the desktop's: one list, and a page for each row that has more. */
export function MobileBotSettingsTab(props: {
  routeBot: RouteBot
  client: RpcClient | null
  showToast: (message: string, durationMs?: number) => void
  /** Null without a route bot. */
  accessRequests: BotAccessRequests | null
  /** Look now, for an agent that looks around. */
  upNext: { lookNow: () => void; busy: boolean }
  /** Settings as a page of its own, headed with a back to where it opened from; absent as a tab. */
  onBack?: { label: string; onPress: () => void }
  /** The host answers: off, every setting is read-only. */
  online: boolean
  hostName: string
  /** The bot's home folder on its computer (null until read), and where to go once Settings deletes it. */
  home: { folderPath: string | null; onDeleted: () => void }
  /** Puts a draft in the bot's Home Chat, where hooks are made; null while no chat shows. */
  onAskInChat?: ((draft: string) => void) | null
  onOpenFile?: (path: string) => void
  /** The page Settings opens on, read as it mounts; absent opens the list. */
  initialPage?: BotSettingsTarget
  /** Opened from a chat for this one page: leaving the page leaves Settings, back to the chat. */
  pageOnly?: boolean
}) {
  const t = useMobileTranslation()
  const hostUpdateLine = useHostUpdateToast().message
  const { applyBot } = props.routeBot
  // Changes on their way to the host, drawn from the tap; one the host refuses is taken off again.
  const [sending, setSending] = useState<readonly BotUpdateParams['updates'][]>([])
  const bot = useMemo(
    () => sending.reduce<SheetBot>(withUpdates, props.routeBot.bot),
    [props.routeBot.bot, sending]
  )
  const drawn = { ...props, routeBot: { ...props.routeBot, bot } }
  const status = props.client ? readConnectionStatusProbe(props.client) : undefined
  const takesColor = useRouteCapability(BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY)
  const takesOutfit = useRouteCapability(BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY)
  const accessBot = { ...bot, accessHost: phoneAccessHost(status, props.hostName) }
  const [saving, setSaving] = useState(false)
  const locked = saving || !props.online
  const offlineBanner = <MobileBotSettingsOffline hostName={props.hostName} client={props.client} />
  const [deleting, setDeleting] = useState(false)
  const [page, setPage] = useState(typeof props.initialPage === 'string' ? props.initialPage : null)
  const target = typeof props.initialPage === 'object' ? props.initialPage : undefined
  const pageOnly = props.pageOnly && target?.kind !== 'work-choice'
  const closePage = () => (pageOnly && props.onBack ? props.onBack.onPress() : setPage(null))
  // Every page's own Back closes it, so none can miss the way back to the chat.
  const showPage = (next: SettingsRootPage | null) => (next ? setPage(next) : closePage())
  useBackClaim(
    page && !OWN_BACK.includes(page)
      ? () => {
          closePage()
          return true
        }
      : null
  )
  const access = props.accessRequests
  const sharing = useMobileBotSharingSettings(drawn, offlineBanner)
  const backToSettings = {
    label: pageOnly
      ? t('bots.settings.backToChat', 'Back to chat')
      : t('bots.lookAround.back', 'Back to Settings'),
    onPress: closePage
  }

  const errorMessage = (error: unknown) => botSaveErrorMessage(error, props.hostName)

  const save = async (updates: BotUpdateParams['updates']): Promise<boolean> => {
    if (!props.client) {
      return false
    }
    const drawsNow = Object.keys(updates).every((key) => DRAWN_AT_ONCE.has(key))
    if (drawsNow) {
      setSending((current) => [...current, updates])
    } else {
      setSaving(true)
    }
    try {
      const reply = botUpdate.interpret(
        await botUpdate.request(
          props.client,
          { botId: bot.id, updates },
          { failWhenDisconnected: true }
        )
      )
      applyBot(reply.bot)
      return true
    } catch (error) {
      const refusal = updates.agent !== undefined ? botFailureMessage(error) : null
      props.showToast(refusal ?? errorMessage(error), 1800)
      return false
    } finally {
      if (drawsNow) {
        setSending((current) => current.filter((entry) => entry !== updates))
      } else {
        setSaving(false)
      }
    }
  }
  const connectors = useMobileBotConnectorSettings(drawn, offlineBanner, {
    accessBot,
    locked,
    save,
    setSaving,
    initialPage: target?.kind === 'work-choice' ? undefined : target
  })
  const knows = useBotSoulMemorySkills(drawn, offlineBanner, page, showPage, backToSettings, save)
  const schedule = useBotScheduleSettings(drawn, {
    banner: offlineBanner,
    locked,
    page,
    setPage: showPage,
    back: backToSettings,
    save
  })
  const whoCanAsk: SettingsFeature = {
    rows: [
      {
        key: 'who-can-ask',
        group: 'access',
        node: (
          <DrillRow
            label={t('bots.settings.whoCanAsk', 'Who can ask')}
            value={whoCanAskLine(
              bot.members,
              access?.requests.length ?? 0,
              t,
              Boolean(bot.shareViewer)
            )}
            detail
            onPress={() => setPage('who-can-ask')}
          />
        )
      }
    ],
    page:
      page === 'who-can-ask' ? (
        <MobileBotWhoCanAskPage
          {...drawn}
          bot={accessBot}
          access={access}
          locked={locked}
          banner={offlineBanner}
          onBack={backToSettings}
          save={save}
          setSaving={setSaving}
        />
      ) : null
  }
  // In the desktop's order within each group: Access is Connectors, Who can ask, Tools, then Skills.
  const sharedFrom = useBotSharedFromSettings(drawn, { banner: offlineBanner, page, setPage })
  const features = [sharedFrom, schedule, connectors, whoCanAsk, knows, sharing]

  const upload = async (png: string): Promise<boolean> => {
    if (!props.client) {
      return false
    }
    try {
      const reply = botAvatarUpload.interpret(
        await botAvatarUpload.request(
          props.client,
          { botId: bot.id, png },
          { failWhenDisconnected: true }
        )
      )
      applyBot(reply.bot)
      return true
    } catch (error) {
      props.showToast(errorMessage(error), 1800)
      return false
    }
  }

  const deleteBot = async (client: RpcClient) => {
    setSaving(true)
    // The destructive confirm press is also the send's start: one buzz, the confirm kind.
    triggerMediumImpact()
    try {
      botDelete.interpret(
        await botDelete.request(client, { botId: bot.id }, { failWhenDisconnected: true })
      )
      props.home.onDeleted()
    } catch (error) {
      triggerError()
      props.showToast(
        isHostNotConnectedError(error)
          ? errorMessage(error)
          : error instanceof Error && error.message === UNSAVED_DRAFTS_REMOVAL_REFUSAL
            ? t(
                'bots.settings.deleteUnsavedDrafts',
                'Its folder has unsaved editor changes. Save or close them on {{host}}, then delete again.',
                { host: props.hostName }
              )
            : t('bots.settings.deleteFailed', 'Something went wrong. Try again.'),
        1800
      )
    } finally {
      setSaving(false)
    }
  }

  const featurePage = features.find((feature) => feature.page)?.page
  const levelNode = (): ReactNode => {
    if (featurePage) {
      return featurePage
    }

    if (deleting) {
      return (
        <ConfirmContent
          title={t('bots.settings.deleteTitle', 'Delete {{name}}?', { name: bot.name })}
          message={
            props.home.folderPath
              ? t(
                  'bots.settings.deleteDetail',
                  'Its folder stays at {{path}}, with its soul and memory.',
                  { path: props.home.folderPath }
                )
              : t(
                  'bots.settings.deleteDetailNoPath',
                  'Its folder stays on {{host}}, with its soul and memory.',
                  { host: props.hostName }
                )
          }
          confirmLabel={t('bots.settings.deleteConfirm', 'Delete bot')}
          destructive
          onCancel={() => setDeleting(false)}
          onConfirm={() => props.client && void deleteBot(props.client)}
        />
      )
    }

    if (page === 'identity') {
      return (
        <MobileBotIdentityPage
          bot={bot}
          avatar={props.routeBot.avatar}
          takesColor={takesColor}
          takesOutfit={takesOutfit}
          disabled={!props.online}
          banner={offlineBanner}
          onCancel={closePage}
          onSave={save}
          onUpload={upload}
          showToast={props.showToast}
        />
      )
    }
    if (page === 'agent') {
      return (
        <MobileBotAgentPage
          bot={bot}
          client={props.client}
          online={props.online}
          disabled={locked}
          banner={offlineBanner}
          onBack={backToSettings}
          onLaunch={(launch) => void save({ launch })}
          onSwitch={async (agent) => {
            // The Home Chat starts fresh now, not on its next message, as the desktop's switch does.
            if ((await save({ agent, launch: null })) && props.client) {
              await ensureBotHomeChat(props.client, bot.id, undefined, hostUpdateLine).then(
                ({ refusal }) => refusal && props.showToast(refusal, 3000)
              )
            }
          }}
        />
      )
    }
    if (page === 'computer') {
      return (
        <MobileBotComputerPage
          client={props.client}
          online={props.online}
          hostName={props.hostName}
          folderPath={props.home.folderPath}
          banner={offlineBanner}
          showToast={props.showToast}
          onBack={backToSettings}
        />
      )
    }
    if (page === 'stale') {
      return (
        <MobileBotStalePage
          stale={bot.itemsStale}
          disabled={locked}
          banner={offlineBanner}
          onBack={backToSettings}
          onPick={(itemsStale) => {
            void save({ itemsStale })
            closePage()
          }}
        />
      )
    }
    if (page === 'permissions') {
      return (
        <MobileBotPermissionsPage
          bot={bot}
          disabled={!props.online}
          banner={offlineBanner}
          onBack={backToSettings}
          onPick={(permissionMode) => {
            void save({ permissionMode })
            closePage()
          }}
        />
      )
    }
    return (
      <MobileBotSettingsRoot
        bot={bot}
        avatar={props.routeBot.avatar}
        hostName={props.hostName}
        online={props.online}
        locked={locked}
        lit={target?.kind === 'work-choice' ? target.topic : undefined}
        open={setPage}
        setActive={(active) => void save({ paused: !active })}
        setNotification={(key, on) =>
          void save({ notifications: { ...bot.notifications, [key]: on } })
        }
        setWorkChoice={(updates) => void save(updates)}
        onDelete={() => setDeleting(true)}
        rows={features.flatMap((feature) => feature.rows)}
        header={
          <>
            {props.onBack ? (
              <SheetHeader title={t('bots.sheet.settings', 'Settings')} onBack={props.onBack} />
            ) : null}
            {offlineBanner}
          </>
        }
      />
    )
  }
  // Each page slides in over the list, and back off it, as the pages the Items page pushes do.
  const level = page ?? (featurePage ? 'feature' : null)
  return (
    <PushLevels level={level ?? 'list'} depth={level ? 1 : 0}>
      {levelNode()}
    </PushLevels>
  )
}
