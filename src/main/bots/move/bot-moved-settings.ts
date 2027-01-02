// What of a bot's record goes to its new computer. Every field is in the list, so a new one doesn't
// compile until somebody has decided.
import type { Bot } from '#shared/bot-types'
import { BotSchema } from '#shared/bots/core/bot-record-schemas'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

/** `here`: about this computer, or a sign-in kept on it. `made`: the arrival makes its own.
 *  `chat` and `event`: names chats or item events, which are called otherwise there. */
const FIELDS: Record<keyof Bot, 'goes' | 'chat' | 'event' | 'here' | 'made'> = {
  id: 'made',
  name: 'made',
  hostId: 'made',
  folder: 'made',
  folderWorkspaceId: 'made',
  updatedAt: 'made',
  agent: 'goes',
  avatar: 'goes',
  avatarColor: 'goes',
  avatarOutfit: 'goes',
  generatedOverMascot: 'goes',
  avatarRevision: 'goes',
  avatarRevisionEpoch: 'goes',
  paused: 'goes',
  permissionMode: 'goes',
  launch: 'goes',
  launchRevision: 'goes',
  notifications: 'goes',
  members: 'goes',
  // Their apps and links are kept by the cloud, by account and bot.
  slack: 'goes',
  slackApps: 'goes',
  slackPending: 'goes',
  slackRemoved: 'goes',
  slackMirror: 'goes',
  linear: 'goes',
  linearWorkspaces: 'goes',
  github: 'goes',
  discordServers: 'goes',
  teamsCompanies: 'goes',
  lookAround: 'goes',
  tidyUp: 'goes',
  itemsStale: 'goes',
  codeWork: 'goes',
  questions: 'goes',
  firstRun: 'goes',
  acceptedOffers: 'goes',
  offerAnswers: 'goes',
  cancelledWaits: 'goes',
  importedFrom: 'goes',
  sharedFrom: 'goes',
  templateId: 'goes',
  createdAt: 'goes',
  chatStartedAt: 'goes',
  chatAgent: 'goes',
  pastOwners: 'goes',
  chatSessionId: 'chat',
  homePermissionFollowed: 'chat',
  homeHandoffs: 'chat',
  shares: 'chat',
  itemsSeen: 'event',
  itemsCleared: 'event',
  itemsSeenBy: 'event',
  itemsClearedBy: 'event',
  itemActivityMarks: 'event',
  itemActivityMarksBy: 'event',
  telegramBots: 'here',
  larkApps: 'here',
  pluginAccounts: 'here',
  google: 'here',
  googleAccounts: 'here',
  hostMcpServers: 'here',
  projectId: 'here',
  projectByTeammate: 'here',
  projectSecretGrants: 'here',
  skillProjects: 'here',
  handedPairedWorkspaces: 'here',
  sidebarOrder: 'here',
  remoteOfferKickoff: 'here',
  deleting: 'here',
  // Only in answers, never saved.
  workChoiceDefaults: 'here',
  belongsTo: 'here',
  waitsForTool: 'here',
  shareViewer: 'here'
}
const goes = (field: string) =>
  Object.hasOwn(FIELDS, field) &&
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked just above
  !['here', 'made'].includes(FIELDS[field as keyof Bot])

/** Read as the next start would read them. */
export const MovedSettings = lazyZodSchema(() =>
  BotSchema.partial().transform((bot): Partial<Bot> =>
    Object.fromEntries(Object.entries(bot).filter(([field]) => goes(field)))
  )
)

/** The settings as they are here. `chats`: each chat's id here by its old one; `events`: what every item
 *  event's id went up by, and `last`, the last of them: a mark may name a later one, of another bot. */
export function settingsHere(
  sent: Partial<Bot>,
  chats: Readonly<Record<string, string>>,
  { events, last }: { events: number; last: number }
): Partial<Bot> {
  const chatHere = (id: string | null | undefined) =>
    id && Object.hasOwn(chats, id) ? chats[id]! : undefined
  // 0 names no event.
  const eventHere = (id: number) => (id > 0 && last > 0 ? Math.min(id, last) + events : 0)
  const eventsIn = (value: unknown): unknown =>
    typeof value === 'number'
      ? eventHere(value)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, eventsIn(each)]))
        : value
  const moved = Object.fromEntries(
    Object.entries(sent).map(([field, value]) => [
      field,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MovedSettings has no other field
      FIELDS[field as keyof Bot] === 'event' ? eventsIn(value) : value
    ])
  )
  const { chatSessionId, homePermissionFollowed, homeHandoffs, shares } = sent
  return BotSchema.partial().parse({
    ...moved,
    chatSessionId: chatHere(chatSessionId) ?? null,
    homePermissionFollowed:
      homePermissionFollowed &&
      Object.fromEntries(
        Object.entries(homePermissionFollowed).flatMap(([id, mode]) => {
          const here = chatHere(id)
          return here ? [[here, mode]] : []
        })
      ),
    homeHandoffs:
      homeHandoffs &&
      Object.fromEntries(
        Object.entries(homeHandoffs).flatMap(([person, receipt]) => {
          const sessionId = chatHere(receipt.sessionId)
          return sessionId
            ? [
                [
                  person,
                  {
                    ...receipt,
                    sessionId,
                    // A replaced Chat may stay behind (cleared or deleted): null keeps the receipt parseable.
                    replaced: chatHere(receipt.replaced) ?? null,
                    // An operation id of the provider boundary, never a chat id: it needs no remapping.
                    context: receipt.context,
                    // A root of the source host; no destination root is known here, and a stale one
                    // would misdirect unread-mail cleanup and adoption matching.
                    replacedRoot: undefined
                  }
                ]
              ]
            : []
        })
      ),
    shares: shares?.map((share) => {
      if (share.kind !== 'account') {
        return share
      }
      const { homeAgent, ...rest } = share
      const homeSessionId = chatHere(share.homeSessionId)
      const agent = homeAgent && chatHere(homeAgent.sessionId)
      return {
        ...rest,
        homeSessionId,
        ...(agent ? { homeAgent: { ...homeAgent, sessionId: agent } } : {})
      }
    })
  })
}
