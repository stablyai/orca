import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useHostUpdateToast } from '../../host-update-notice/HostUpdateNotice'
import {
  BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY,
  BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY
} from '../../../../src/shared/bot-runtime-capabilities'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '../../../../src/shared/worktree/removal/removal'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { botDeleteText } from '#shared/bots/deletion/bot-delete-copy'
import { botAvatarUpload, botDelete, readBotDeletePlan } from '../core/bot-sheet-operations'
import { useBotSettingSaves } from './use-bot-setting-saves'
import { phoneAccessHost } from '../access/bot-access-request-copy'
import type { BotAccessRequests } from '../access/use-bot-access-requests'
import type { RouteBot } from '../panel/use-route-bot'
import { BotHostConnectedContext } from '../panel/bot-host-connected'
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
import { botAgentLabel, botSaveErrorMessage } from '../core/mobile-bot-sheet-copy'
import { botFailureMessage } from '../core/bot-failure-message'
import { useBotScheduleSettings } from './MobileBotScheduleSettings'
import { whoCanAskLine } from './bot-settings-lines'
import { DrillRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { failToast } from '../../components/feedback/fail-toast'

/** Pages that claim Back themselves, for the pages they open. */
const OWN_BACK: readonly SettingsRootPage[] = ['tools', 'look-around', 'tidy-up', 'original']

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
  /** The host answers, a short drop aside: off, every setting is read-only. */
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
  const { bot, saving, setSaving, save, draw } = useBotSettingSaves({
    ...props,
    onFailed: (error, updates) => {
      const refusal = updates.agent !== undefined ? botFailureMessage(error) : null
      failToast(props.showToast, refusal ?? errorMessage(error), 1800)
    }
  })
  const drawn = { ...props, routeBot: { ...props.routeBot, bot } }
  const status = props.client ? readConnectionStatusProbe(props.client) : undefined
  const takesColor = useRouteCapability(BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY)
  const takesOutfit = useRouteCapability(BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY)
  const accessBot = { ...bot, accessHost: phoneAccessHost(status, props.hostName) }
  const locked = saving || !props.online
  const connected = useContext(BotHostConnectedContext)
  const offlineBanner = (
    <RouteOfflineBanner host={{ name: props.hostName, client: props.client, online: connected }} />
  )
  const [deleting, setDeleting] = useState<{
    plan: BotDeletePlan | null
    again?: boolean
  } | null>(null)
  const [page, setPage] = useState(typeof props.initialPage === 'string' ? props.initialPage : null)
  const target = typeof props.initialPage === 'object' ? props.initialPage : undefined
  const pageOnly = props.pageOnly && target?.kind !== 'work-choice'
  const closePage = () => (pageOnly && props.onBack ? props.onBack.onPress() : setPage(null))
  // Every page's own Back closes it, so none can miss the way back to the chat.
  const showPage = (next: SettingsRootPage | null) => (next ? setPage(next) : closePage())
  const shownPage = useRef(page)
  useEffect(() => {
    shownPage.current = page
  }, [page])
  const goBack = deleting
    ? () => setDeleting(null)
    : page && !OWN_BACK.includes(page)
      ? closePage
      : null
  useBackClaim(
    goBack &&
      (() => {
        goBack()
        return true
      })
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
      failToast(props.showToast, errorMessage(error), 1800)
      return false
    }
  }

  const deleteErrorMessage = (error: unknown) =>
    isHostNotConnectedError(error)
      ? errorMessage(error)
      : error instanceof Error && error.message === UNSAVED_DRAFTS_REMOVAL_REFUSAL
        ? t(
            'bots.settings.deleteUnsavedDrafts',
            'Its folder has unsaved editor changes. Save or close them on {{host}}, then delete again.',
            { host: props.hostName }
          )
        : (botFailureMessage(error) ??
          t('bots.settings.deleteFailed', 'Something went wrong. Try again.'))

  const askToDelete = async (client: RpcClient) => {
    setSaving(true)
    try {
      const plan = await readBotDeletePlan(client, bot.id)
      // Another page opened meanwhile keeps the screen.
      if (shownPage.current === null) {
        setDeleting({ plan })
      }
    } catch (error) {
      failToast(props.showToast, deleteErrorMessage(error), 1800)
    } finally {
      setSaving(false)
    }
  }

  const deleteBot = async (client: RpcClient, plan: BotDeletePlan | null) => {
    setSaving(true)
    try {
      const { changed } = botDelete.interpret(
        await botDelete.request(
          client,
          { botId: bot.id, ...(plan ? { confirmed: plan } : {}) },
          { failWhenDisconnected: true }
        )
      )
      if (changed) {
        setDeleting({ plan: changed, again: true })
        return
      }
      props.home.onDeleted()
    } catch (error) {
      triggerError()
      props.showToast(deleteErrorMessage(error), 1800)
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
            deleting.plan
              ? botDeleteText(t, deleting.plan, botAgentLabel, deleting.again)
              : props.home.folderPath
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
          onCancel={() => setDeleting(null)}
          onConfirm={() => props.client && void deleteBot(props.client, deleting.plan)}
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
          online={connected}
          disabled={locked}
          banner={offlineBanner}
          onBack={backToSettings}
          onLaunch={(launch) => void save({ launch })}
          onSwitch={async (agent) => {
            // The Home Chat starts fresh now, not on its next message, as the desktop's switch does.
            if ((await save({ agent, launch: null })) && props.client) {
              await ensureBotHomeChat(props.client, bot.id, undefined, hostUpdateLine).then(
                ({ refusal }) => refusal && failToast(props.showToast, refusal, 3000)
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
          online={connected}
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
          void draw((saved) => ({ notifications: { ...saved.notifications, [key]: on } }))
        }
        setWorkChoice={(updates) => void save(updates)}
        onDelete={() => props.client && void askToDelete(props.client)}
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
