import { BotSessionLinkResolver } from './BotSessionLinkResolver'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { Alert } from 'react-native'
import { useRouter } from 'expo-router'
import { PickerModal } from '../../components/sheets/PickerModal'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import { NewWorkspaceLoadingDrawer } from '../../new-workspace/NewWorkspaceLoadingDrawer'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { HostProfile } from '../../host-catalog/host-profile'
import { redeemBotAccessRequest } from './bot-access-request-redeem'
import {
  accessRequestRefusalLine,
  botItemLinkNotOwnerLine,
  botLinkMissingLine,
  BOT_LINK_UPDATE_NOTICE,
  botLinkUnreachableLine,
  botLinkUpdateNeededLine
} from './bot-link-copy'
import {
  redeemOnFirstHost,
  resolveAccessRequestNotHere,
  resolveBotLink,
  type BotLinkMatch,
  type BotLinkResolution
} from '../../../../src/shared/bots/bot-link-resolution'
import { withLinkedItem, type BotLinkTarget } from './bot-link-target'
import { useOpenBotHome } from '../chats/use-open-bot-home'
import { liveBotMatch, type BotLinkComputerAnswer } from './bot-link-host-reads'
import { useOpenHostStackRoute } from '../../navigation/use-open-host-stack-route'
import type { MobileSessionRouteParams } from '../../session/mobile-session-route'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import type { HostStackRouteTarget } from '../../navigation/host-stack-navigation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import {
  abortWhenNotPending,
  botLinkPublishGeneration,
  clearBotLink,
  continueBotLink,
  isPendingBotLink,
  readPendingBotLink,
  type PendingBotLink,
  subscribeToPendingBotLink
} from './pending-bot-link'
import { useBotLinkHostAnswers, type BotLinkHostAnswers } from './use-bot-link-host-answers'

type BotLinkOpen = {
  runtimeId?: string
  computer: BotLinkComputerAnswer
  bot: BotLinkMatch['bot']
  botItem?: number
  /** The bots that computer lists, for an item another of them owns. */
  hostBots?: readonly BotLinkMatch['bot'][]
}

/** Opens `orca://bot/…` links on the computer that lists the bot: a paired host, or a server it
 *  relays, on that paired host's screen. Stays mounted: unmounting would cancel the open. */
export function BotLinkRouter() {
  const link = useSyncExternalStore(subscribeToPendingBotLink, readPendingBotLink)
  const openBotHome = useOpenBotHome()
  // A chat or room waits for its computer's screen to commit, past the link's own steps.
  const openSession = useOpenMobileSession()
  const openHostRoute = useOpenHostStackRoute(true)
  const openRoom = useCallback(
    (hostId: string, target: HostStackRouteTarget) => {
      // A newer link drops a room still waiting, whether or not that link opens anything.
      const generation = botLinkPublishGeneration()
      openHostRoute(hostId, target, () => botLinkPublishGeneration() === generation)
    },
    [openHostRoute]
  )
  const router = useRouter()
  const t = useMobileTranslation()
  const open = useCallback(
    ({ computer, bot, botItem, hostBots, runtimeId }: BotLinkOpen) => {
      // A newer link supersedes this open from the moment it is published, not once it opens something.
      const generation = botLinkPublishGeneration()
      const current = (): boolean => botLinkPublishGeneration() === generation
      const source = runtimeId ? { sourceId: computer.installationId, runtimeId } : undefined
      openBotHome(computer, bot, { current, item: botItem, hostBots, source })
    },
    [openBotHome]
  )
  const showUpdateNeeded = useCallback(
    (hosts: readonly HostProfile[], names: readonly string[]) => {
      if (hosts.length === 1 && names.length === 1) {
        // The host list still shows the bot as a folder there; the line says why the link stopped short.
        router.push({
          pathname: '/h/[hostId]',
          params: { hostId: hosts[0].id, linkNotice: BOT_LINK_UPDATE_NOTICE }
        })
        return
      }
      Alert.alert(
        t('bots.link.updateOrca', 'Update Orca'),
        botLinkUpdateNeededLine(t, names, getUiIntlLocale())
      )
    },
    [router, t]
  )
  const linkId = link?.id
  const done = useCallback(() => {
    if (linkId !== undefined) {
      clearBotLink(linkId)
    }
  }, [linkId])
  const continueWith = useCallback(
    (target: BotLinkTarget) => {
      if (linkId !== undefined) {
        continueBotLink(linkId, target)
      }
    },
    [linkId]
  )
  if (link === null) {
    return null
  }
  return (
    <BotLinkSteps
      key={link.id}
      link={link}
      onOpen={open}
      onOpenSession={openSession}
      onOpenRoom={openRoom}
      onUpdateNeeded={showUpdateNeeded}
      onContinue={continueWith}
      onDone={done}
    />
  )
}

/** One link's steps; its session → bot → session hand-offs share one wait for the paired hosts. */
function BotLinkSteps({
  link,
  onOpen,
  onOpenSession,
  onOpenRoom,
  onUpdateNeeded,
  onContinue,
  onDone
}: {
  link: PendingBotLink
  onOpen: (open: BotLinkOpen) => void
  onOpenSession: (params: MobileSessionRouteParams) => void
  onOpenRoom: (hostId: string, target: HostStackRouteTarget) => void
  onUpdateNeeded: (hosts: readonly HostProfile[], names: readonly string[]) => void
  onContinue: (target: BotLinkTarget) => void
  onDone: () => void
}) {
  const { target } = link
  const botId = target.kind === 'access-request' ? undefined : target.botId
  const gate = useBotLinkHostAnswers(botId)
  if (target.kind === 'session') {
    return (
      <BotSessionLinkResolver
        link={link}
        target={target}
        gate={gate}
        onOpenSession={onOpenSession}
        onOpenRoom={onOpenRoom}
        onDone={onDone}
        onFallBack={() =>
          onContinue({ kind: 'bot', botId: target.botId, conversation: target.conversation })
        }
      />
    )
  }
  return (
    <BotLinkResolver
      link={link}
      target={target}
      gate={gate}
      onOpen={onOpen}
      onOpenThread={(hostKey) =>
        target.kind === 'bot' &&
        target.conversation &&
        onContinue({ ...target, kind: 'session', conversation: target.conversation, hostKey })
      }
      onUpdateNeeded={onUpdateNeeded}
      onDone={onDone}
    />
  )
}

function BotLinkResolver({
  link,
  target,
  gate,
  onOpen,
  onOpenThread,
  onUpdateNeeded,
  onDone
}: {
  link: PendingBotLink
  target: Exclude<BotLinkTarget, { kind: 'session' }>
  gate: BotLinkHostAnswers
  onOpen: (open: BotLinkOpen) => void
  /** A thread link goes on to look up its conversation on the chosen computer, keeping the link. */
  onOpenThread: (hostKey: string) => void
  /** Direct paired hosts too old, and the names of every computer too old. */
  onUpdateNeeded: (hosts: readonly HostProfile[], names: readonly string[]) => void
  onDone: () => void
}) {
  const t = useMobileTranslation()
  const { hosts, answers, computers, clientFor } = gate
  type Redeemed = BotLinkResolution & { runtimeId?: string }
  const [redeemed, setRedeemed] = useState<Redeemed | null>(null)
  const [pickerOpen, setPickerOpen] = useState(true)
  const pickedRef = useRef<BotLinkMatch | null>(null)
  const settledRef = useRef(false)
  const botResolution = useMemo(
    () => (target.kind === 'bot' && answers ? resolveBotLink(target.botId, answers) : null),
    [target, answers]
  )
  const resolution = target.kind === 'bot' ? botResolution : redeemed
  const thread = target.kind === 'bot' && target.conversation !== undefined
  const hostsById = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts])
  // Answers name computers by key; a relayed server by its own name.
  const nameOf = useCallback(
    (key: string) => {
      const computer = computers.get(key)
      return computer?.serverLabel ?? hostsById.get(computer?.pairedHostId ?? '')?.name
    },
    [computers, hostsById]
  )
  const hostNames = useCallback(
    (keys: readonly string[]) => keys.flatMap((key) => nameOf(key) ?? []),
    [nameOf]
  )
  const toOpen = useCallback(
    (match: BotLinkMatch): BotLinkOpen | null => {
      const computer = computers.get(match.hostId)
      const listed = computer?.answer
      const opening = computer && {
        computer,
        bot: match.bot,
        ...(listed?.kind === 'bots' ? { hostBots: listed.bots } : {})
      }
      return opening ? withLinkedItem(target, opening) : null
    },
    [computers, target]
  )

  const redeem = useEffectEvent((signal: AbortSignal) => {
    if (target.kind !== 'access-request' || answers === null) {
      return
    }
    // A direct connection and its relay can have different permissions.
    const keys = new Set(
      answers.flatMap(({ hostId, answer }) => (answer.kind === 'bots' ? [hostId] : []))
    )
    for (const { key, answer, pairedHostId } of computers.values()) {
      if (answer.kind === 'bots' && clientFor(pairedHostId)?.getState() === 'connected') {
        keys.add(key)
      }
    }
    const routes = { computers, clientFor, replies: new Map<string, RpcResponse>() }
    const result = redeemOnFirstHost([...keys], (key) =>
      redeemBotAccessRequest(key, target.token, signal, routes)
    ).catch(() => ({ kind: 'failed' as const }))
    void result.then((redemption) => {
      if (signal.aborted) {
        return
      }
      if (redemption.kind === 'not-here') {
        setRedeemed(resolveAccessRequestNotHere(answers))
        return
      }
      if (redemption.kind !== 'redeemed') {
        Alert.alert(
          t('bots.link.openRequestFailed', 'Couldn’t open request'),
          accessRequestRefusalLine(redemption)
        )
        onDone()
        return
      }
      setRedeemed({ ...redemption.resolution, runtimeId: redemption.runtimeId })
    })
  })
  const readyToRedeem = target.kind === 'access-request' && answers !== null
  useEffect(() => {
    if (!readyToRedeem) {
      return
    }
    const attempt = new AbortController()
    const stopWatching = abortWhenNotPending(link, attempt)
    redeem(attempt.signal)
    return () => {
      stopWatching()
      attempt.abort()
    }
  }, [link, readyToRedeem])

  useEffect(() => {
    if (
      resolution === null ||
      resolution.kind === 'pick' ||
      settledRef.current ||
      !isPendingBotLink(link)
    ) {
      return
    }
    settledRef.current = true
    switch (resolution.kind) {
      case 'open': {
        const match = liveBotMatch(resolution.match, gate, redeemed)
        if (thread) {
          onOpenThread(match.hostId)
          return
        }
        const opening = toOpen(match)
        if (opening) {
          onOpen({ ...opening, runtimeId: redeemed?.runtimeId })
        }
        break
      }
      case 'update-needed':
        onUpdateNeeded(
          resolution.hostIds.flatMap((key) => {
            const computer = computers.get(key)
            const direct = computer?.executionHost === LOCAL_EXECUTION_HOST_ID
            return (direct && hostsById.get(computer.pairedHostId)) || []
          }),
          hostNames(resolution.hostIds)
        )
        break
      case 'unreachable':
        Alert.alert(
          t('bots.link.botNotFound', 'Bot not found'),
          botLinkUnreachableLine(t, hostNames(resolution.hostIds), getUiIntlLocale())
        )
        break
      case 'missing':
        if (target.kind === 'bot' && target.botItem !== undefined) {
          Alert.alert(t('bots.link.itemNotOpened', 'Can’t open this'), botItemLinkNotOwnerLine(t))
          break
        }
        Alert.alert(t('bots.link.botNotFound', 'Bot not found'), botLinkMissingLine(t))
    }
    onDone()
  }, [
    resolution,
    redeemed,
    gate,
    link,
    target,
    thread,
    computers,
    hostsById,
    hostNames,
    toOpen,
    onOpen,
    onOpenThread,
    onUpdateNeeded,
    onDone,
    t
  ])

  if (resolution?.kind !== 'pick') {
    // The same waiting drawer Home's New Workspace shows over Home; backdrop or drag cancels.
    return (
      <NewWorkspaceLoadingDrawer visible={resolution === null} download={null} onCancel={onDone} />
    )
  }
  const choices = resolution.matches
  return (
    <PickerModal
      title={t('bots.link.openOn', 'Open {{name}} On', { name: choices[0].bot.name })}
      visible={pickerOpen}
      options={choices.flatMap((choice) => {
        const computer = computers.get(choice.hostId)
        const paired = computer && hostsById.get(computer.pairedHostId)
        if (!computer || !paired) {
          return []
        }
        // A relayed server says which paired computer reaches it.
        return computer.serverLabel
          ? [{ value: choice.hostId, label: computer.serverLabel, subtitle: paired.name }]
          : hostPickerOptions(t, [paired]).map((option) => ({ ...option, value: choice.hostId }))
      })}
      selected=""
      onSelect={(hostId) => {
        pickedRef.current = choices.find((choice) => choice.hostId === hostId) ?? null
        setPickerOpen(false)
      }}
      onClose={() => setPickerOpen(false)}
      onAfterClose={() => {
        if (!isPendingBotLink(link)) {
          return
        }
        if (thread && pickedRef.current) {
          onOpenThread(pickedRef.current.hostId)
          return
        }
        const opening = pickedRef.current && toOpen(pickedRef.current)
        if (opening) {
          onOpen(opening)
        }
        onDone()
      }}
    />
  )
}
