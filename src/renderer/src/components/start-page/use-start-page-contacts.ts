import { useCallback, useMemo, useState } from 'react'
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
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type {
  StartPageContact,
  StartPageContactPick
} from '@/lib/workspace/creation/start-page-contact-pick'
import { botRefKey, botTarget } from '@/lib/bot-hosts'
import { useHostStructuredAgent } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { structuredAgentAcceptsImages } from '#shared/agent-session/options/structured-agent-image-support'
import { botGroupMemberBots } from '#shared/bots/groups/bot-group-roster'
import { sortBotsBySidebarOrder } from '#shared/bots/workspaces/bot-homes'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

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

const contactKey = ({ kind, ...ref }: StartPageContactPick): string => `${kind}:${botRefKey(ref)}`

async function startContactChat(
  source: StartPageContact['source'],
  text: string,
  images: readonly NativeChatComposerDraftImage[],
  onClose: (outcome: ComposerSubmitOutcome) => void,
  isCancelled: () => boolean,
  isInFront: (() => boolean) | undefined,
  setStarting: (starting: boolean) => void
): Promise<void> {
  const onSaid = (): void => onClose('created')
  try {
    const chats = await import('@/components/bots/chats/start-chat-with-message')
    await ('bot' in source
      ? chats.startBotChatWithMessage(
          source.bot,
          { text, attachments: imageSendAttachments(images) },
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
  onClose,
  isCancelled,
  isInFront
}: {
  enabled: boolean
  resumed: StartPageContactPick | undefined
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
  const [stored, setPicked] = useState<StartPageContactPick | null>(resumed ?? null)
  const [starting, setStarting] = useState(false)
  const picked = offered ? stored : null
  const pickedKey = picked && contactKey(picked)
  const contact = contacts.find(({ key }) => key === pickedKey) ?? null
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
      return startContactChat(
        contact.source,
        text,
        images,
        onClose,
        isCancelled,
        isInFront,
        setStarting
      )
    },
    [contact, starting, onClose, isCancelled, isInFront]
  )

  const choose = useCallback(
    (next: StartPageContact | null): void =>
      setPicked(next && { kind: next.kind, hostId: next.hostId, id: next.id, name: next.name }),
    []
  )

  return {
    offered,
    contacts,
    picked,
    pickedKey,
    choose,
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
