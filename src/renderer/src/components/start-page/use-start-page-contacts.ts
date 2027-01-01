import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import {
  imageSendAttachments,
  promptWithImagePaths
} from '@/lib/agent-session/launch/prompt/launch-prompt-images'
import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import { readBots, subscribeToBotCatalog } from '@/lib/bot-catalog'
import { readLiveBotHostIds, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { watchBotGroups } from '@/lib/bot-group-list'
import {
  useAppStateViewActive,
  useAppViewExternalStore
} from '@/store/retained-views/app-state-view'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type {
  StartPageContact,
  StartPageContactPick
} from '@/lib/workspace/creation/start-page-contact-pick'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import { botRefKey, botTarget } from '@/lib/bot-hosts'
import { useHostStructuredAgent } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { structuredAgentAcceptsImages } from '#shared/agent-session/options/structured-agent-image-support'
import { botGroupMemberBots } from '#shared/bots/groups/bot-group-roster'
import { sortBotsBySidebarOrder } from '#shared/bots/workspaces/bot-homes'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  readLastStartPageContact,
  readStartPageContactStanding,
  lastStartPageContactSaver,
  subscribeToStartPageContactStanding,
  type StartPageContactStanding
} from './last-start-page-contact'

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const NONE: readonly never[] = []
const readNone = (): readonly never[] => NONE

/** One of the bot lists, which a page the user left stops following. */
function useBotList<T>(
  offered: boolean,
  subscribe: (listener: () => void) => () => void,
  read: () => readonly T[]
): readonly T[] {
  return useAppViewExternalStore(
    offered ? subscribe : subscribeToNothing,
    offered ? read : readNone
  )
}

/** How long an untouched page waits for a remembered bot's computer to answer. */
const LAST_CONTACT_WAIT_MS = 3000

type PickedContact = {
  pick: StartPageContactPick
  /** Brought back from the last chat; nobody picked it here. */
  remembered?: true
  /** Not known to be reachable yet. */
  unsettled?: true
}

function readLastContact(): PickedContact | null {
  const pick = readLastStartPageContact()
  return pick && readStartPageContactStanding(pick) !== 'away'
    ? { pick, remembered: true, unsettled: true }
    : null
}

const readNoStanding = (): null => null
const isDictating = (state: AppState['dictationState']): boolean =>
  state !== 'idle' && state !== 'error'

/** Lets go of a remembered contact that can't be reached, unless something was written to it. */
function useLastContactSettling(
  pick: StartPageContactPick | null,
  hasTask: boolean,
  ready: boolean,
  settle: (keeps: boolean) => void
): StartPageContactStanding | null {
  const shown = useAppStateViewActive()
  const subscribe = useCallback(
    (listener: () => void) =>
      pick ? subscribeToStartPageContactStanding(pick, listener) : subscribeToNothing(),
    [pick]
  )
  const standing = useAppViewExternalStore<StartPageContactStanding | null>(
    subscribe,
    pick ? () => readStartPageContactStanding(pick) : readNoStanding
  )
  // Its words reach the box only once a sentence ends.
  const dictating = useAppStoreKeyWhen(pick !== null, 'dictationState', isDictating, false)
  const written = hasTask || dictating
  const writtenTo = useRef<StartPageContactPick | null>(null)
  useEffect(() => {
    // Out of sight, what is known of its computer stays as it was.
    if (!pick || !shown) {
      return
    }
    // Deleting what was written does not let the recipient change.
    if (written) {
      writtenTo.current = pick
    }
    const keeps = writtenTo.current === pick
    if (standing !== 'waiting') {
      settle(keeps || standing === 'here')
      return
    }
    // It can be written to already; the list still being read says whether it is gone.
    if (ready) {
      return
    }
    const timer = setTimeout(() => settle(keeps), LAST_CONTACT_WAIT_MS)
    return () => clearTimeout(timer)
  }, [pick, shown, written, ready, standing, settle])
  return standing
}

const contactKey = ({ kind, ...ref }: StartPageContactPick): string => `${kind}:${botRefKey(ref)}`

type ContactDraft = { target: string; text: string; newChatId: string }

async function startContactChat(
  contact: StartPageContact,
  { text, newChatId }: ContactDraft,
  images: readonly NativeChatComposerDraftImage[],
  onClose: (outcome: ComposerSubmitOutcome) => void,
  isCancelled: () => boolean,
  isInFront: (() => boolean) | undefined,
  setStarting: (starting: boolean) => void
): Promise<void> {
  const { source } = contact
  const save = lastStartPageContactSaver(contact)
  const onSaid = (): void => {
    save()
    onClose('created')
  }
  try {
    const chats = await import('@/components/bots/chats/start-chat-with-message')
    await ('bot' in source
      ? chats.startBotChatWithMessage(
          source.bot,
          { text, attachments: imageSendAttachments(images), newChatId },
          onSaid,
          isInFront
        )
      : chats.startBotGroupChatWithMessage(
          source.group,
          promptWithImagePaths(text, images),
          onSaid,
          isInFront
        ))
  } catch (error) {
    if (!isCancelled()) {
      const { botErrorMessage } = await import('@/components/bots/core/bot-presentation')
      toast.error(botErrorMessage(error))
      if (isInFront?.() === false) {
        onClose('unsent')
      }
    }
  } finally {
    setStarting(false)
  }
}

export function useStartPageContacts({
  enabled,
  resumed,
  opensChat,
  hasTask,
  onClose,
  isCancelled,
  isInFront
}: {
  enabled: boolean
  resumed: StartPageContactPick | undefined
  /** A fresh New Chat, which goes back to the bot or group the last one was with. */
  opensChat: boolean
  hasTask: boolean
  onClose: (outcome: ComposerSubmitOutcome) => void
  isCancelled: () => boolean
  isInFront: (() => boolean) | undefined
}) {
  const offered = useAppStoreFieldsWhen(
    enabled,
    ['settings', 'orcaProfileAuthStatus'],
    selectBotsListed,
    false
  )
  const bots = useBotList(offered, subscribeToBotCatalog, readBots)
  const groups = useBotList(offered, watchBotGroups, readBotGroups)
  const liveHostIds = useBotList(offered, subscribeToBotChanges, readLiveBotHostIds)
  const contacts = useMemo((): readonly StartPageContact[] => {
    const all = [
      ...bots.map((bot) => ({ kind: 'bot' as const, owner: bot, source: { bot }, members: [bot] })),
      ...groups.map((group) => ({
        kind: 'group' as const,
        owner: group,
        source: { group },
        members: botGroupMemberBots(group, bots)
      }))
    ]
    const placed = new Map(all.map((entry) => [entry.owner, entry]))
    return sortBotsBySidebarOrder([...placed.keys()]).flatMap((owner) => {
      const entry = placed.get(owner)
      if (!entry) {
        return []
      }
      const pick = { kind: entry.kind, hostId: owner.hostId, id: owner.id, name: owner.name }
      const paused = 'bot' in entry.source && entry.source.bot.paused
      return {
        ...pick,
        key: contactKey(pick),
        paused,
        ready: !paused && liveHostIds.includes(owner.hostId),
        members: entry.members,
        source: entry.source
      }
    })
  }, [bots, groups, liveHostIds])
  const [stored, setStored] = useState<PickedContact | null>(() =>
    resumed ? { pick: resumed } : opensChat && offered ? readLastContact() : null
  )
  const [starting, setStarting] = useState(false)
  const retry = useRef<ContactDraft | null>(null)
  const picked = offered && stored ? stored.pick : null
  const unsettled = stored?.unsettled ? picked : null
  const settle = useCallback((keeps: boolean): void => {
    const typing = document.activeElement?.closest('[data-start-page-box]')
    setStored((now) =>
      !now?.unsettled ? now : keeps ? { pick: now.pick, remembered: true } : null
    )
    if (!keeps && typing) {
      // A plain terminal's command replaces the box that had the keyboard.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) {
          focusOpenStartPage()
        }
      })
    }
  }, [])
  const pickedKey = picked && contactKey(picked)
  const contact = contacts.find(({ key }) => key === pickedKey) ?? null
  const standing = useLastContactSettling(unsettled, hasTask, contact?.ready === true, settle)
  const bot = contact && 'bot' in contact.source ? contact.source.bot : null
  const hostAgent = useHostStructuredAgent(bot ? botTarget(bot) : LOCAL, bot?.agent ?? '')
  const takesImages = bot !== null && structuredAgentAcceptsImages(hostAgent, bot.agent)
  const home = contact && ('bot' in contact.source ? contact.source.bot : contact.source.group)
  const firstMemberAgent = contact?.members[0]?.agent
  const agent: TuiAgent | null =
    firstMemberAgent && isTuiAgent(firstMemberAgent) ? firstMemberAgent : null

  const start = useCallback(
    async (text: string, images: readonly NativeChatComposerDraftImage[]): Promise<void> => {
      if (!contact || starting) {
        return
      }
      setStarting(true)
      const target = JSON.stringify([contact.key, images])
      const draft =
        retry.current?.target === target && retry.current.text === text
          ? retry.current
          : { target, text, newChatId: createNonSecureContextUuid() }
      retry.current = draft
      const close = (outcome: ComposerSubmitOutcome) => {
        retry.current = null
        onClose(outcome)
      }
      return startContactChat(contact, draft, images, close, isCancelled, isInFront, setStarting)
    },
    [contact, starting, onClose, isCancelled, isInFront]
  )

  const choose = useCallback(
    (next: StartPageContact | null): void =>
      setStored(
        next && {
          pick: { kind: next.kind, hostId: next.hostId, id: next.id, name: next.name }
        }
      ),
    []
  )
  const chooseForNewChat = (written: boolean): void =>
    setStored(written || !offered ? null : readLastContact())

  return {
    menu: {
      offered,
      list: contacts,
      pickedKey,
      remembered: stored?.remembered === true && !hasTask,
      onPick: choose
    },
    picked,
    chooseForNewChat,
    name: contact?.name,
    waiting: standing === 'waiting',
    agent,
    takesImages,
    homeKey: home ? folderWorkspaceKey(home.folderWorkspaceId) : undefined,
    holdsFiles: home?.hostId === LOCAL_EXECUTION_HOST_ID,
    start,
    starting,
    // Until it is listed there is no one to reach, and its box must not go to an agent instead.
    startDisabled: starting || !contact?.ready
  }
}
