import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { mascotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import type { BotShareLevel } from '#shared/bots/sharing/bot-share-role'
import type { TeamSharePerson } from '#shared/bots/sharing/bot-share-people'
import {
  teamShareSuggestions,
  teamSharePersonName,
  type TeamShareOwner,
  type TeamShareSuggestion
} from './bot-team-share-people'
import { BotTeamShareDialog } from './BotTeamShareDialog'
import type { GiveAccessAsk } from './give-access-confirm'
import type { BotTeamEveryoneRow } from './use-bot-team-everyone'
import type { TeammateAccessRemoval } from './use-remove-teammate-access'

const BOT: Bot = {
  id: 'ivy',
  name: 'Ivy',
  hostId: 'local',
  folder: 'ivy',
  folderWorkspaceId: 'fw-ivy',
  agent: 'claude',
  avatar: mascotAvatar('G1'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

const NOBODY: ReadonlySet<string> = new Set()
const OWNER: TeamShareOwner = { name: 'Jinwoo Hong', email: 'jinwoo@stably.ai' }

const PEOPLE = {
  alice: { kind: 'account', key: 'alice', name: 'Alice Chen', email: 'alice@stably.ai' },
  ben: { kind: 'account', key: 'ben', name: 'Ben Ode', email: 'ben@fernwood.example' },
  bo: { kind: 'account', key: 'bo', name: 'Bo Park', email: 'bo@stably.ai' },
  dana: { kind: 'invite', key: 'dana', email: 'dana@example.com', emailed: false },
  danaJoined: { kind: 'account', key: 'dana', name: 'Dana Wu', email: 'dana@example.com' },
  mei: { kind: 'account', key: 'mei', name: 'Mei Tanaka', email: 'mei@stably.ai' },
  raj: { kind: 'account', key: 'raj', name: 'Raj Patel', email: 'raj@stably.ai' },
  lena: { kind: 'account', key: 'lena', name: 'Lena Fischer', email: 'lena@stably.ai' },
  boWaiting: {
    kind: 'account',
    key: 'bo',
    name: 'Bo Park',
    email: 'bo@stably.ai',
    answer: 'pending'
  },
  boUnmailed: {
    kind: 'account',
    key: 'bo',
    name: 'Bo Park',
    email: 'bo@example.com',
    answer: 'pending',
    emailed: false
  },
  kai: {
    kind: 'account',
    key: 'kai',
    name: 'Kai',
    email: 'kai@example.com',
    level: 'admin'
  },
  zoe: {
    kind: 'account',
    key: 'zoe',
    name: 'Zoe Hart',
    email: 'zoe@example.com',
    level: 'admin',
    blocked: true
  },
  eli: {
    kind: 'account',
    key: 'eli',
    name: 'Eli Ross',
    email: 'eli@stably.ai',
    answer: 'declined'
  }
} satisfies Record<string, TeamSharePerson>

const EVERYONE: BotTeamEveryoneRow = {
  orgId: 'acme',
  ownerId: 'me',
  teamName: 'Acme',
  on: false,
  readable: true,
  peopleCount: 50,
  leftOut: 0,
  paused: false,
  roles: {},
  askAgain: [],
  saving: false,
  onSwitch: () => {}
}

type PersonKey = keyof typeof PEOPLE

const invite = (email: string): TeamShareSuggestion => ({ kind: 'invite', key: email, email })

const STAGED = {
  priya: invite('priya@stably.ai'),
  dana: invite('dana@example.com'),
  sam: invite('sam@stably.ai')
} satisfies Record<string, TeamShareSuggestion>

type StagedKey = keyof typeof STAGED

const NONE_STAGED: readonly StagedKey[] = []

function Scene({
  people: initial,
  query: initialQuery = '',
  staged: initialStaged = NONE_STAGED,
  levels = false,
  refusal: initialRefusal,
  owner = OWNER
}: {
  people: readonly PersonKey[]
  query?: string
  staged?: readonly StagedKey[]
  levels?: boolean
  refusal?: string
  owner?: TeamShareOwner
}): React.JSX.Element {
  const [people, setPeople] = useState<TeamSharePerson[]>(initial.map((key) => PEOPLE[key]))
  const [query, setQuery] = useState(initialQuery)
  const [staged, setStaged] = useState<TeamShareSuggestion[]>(
    initialStaged.map((key) => STAGED[key])
  )
  const [refusal, setRefusal] = useState(initialRefusal)
  const [giveAsk, setGiveAsk] = useState<GiveAccessAsk | null>(null)
  const [answer, setAnswer] = useState<((give: boolean) => void) | null>(null)
  const drop = (key: string) => setPeople((current) => current.filter((entry) => entry.key !== key))
  const removal: TeammateAccessRemoval = {
    copy: (person) => ({
      title: `Remove ${person.name}’s access?`,
      description: `${person.name.split(' ')[0]} loses access to ${BOT.name} and their devices are disconnected from it. Their workspace on your computer closes, including its terminals, and automations made for them are paused. Their chats stay.`,
      confirmLabel: 'Remove access'
    }),
    asks: () => true,
    remove: async (person) => {
      drop(person.shareId)
      return true
    },
    confirmAndRemove: async () => false
  }
  return (
    <div className="min-h-[640px]">
      <BotTeamShareDialog
        bot={BOT}
        hostName={`${owner.name.split(' ')[0]}’s MacBook Pro`}
        owner={owner}
        everyone={levels ? EVERYONE : null}
        people={people}
        beyondTeam={false}
        savingLevels={NOBODY}
        showsLevels={levels}
        query={query}
        onQueryChange={setQuery}
        suggestions={teamShareSuggestions(query, [])}
        staged={staged}
        onStage={(suggestion) => {
          setQuery('')
          setStaged([...staged, suggestion])
        }}
        onUnstage={(suggestion) => {
          setRefusal(undefined)
          setStaged(staged.filter((entry) => entry.key !== suggestion.key))
        }}
        refusal={refusal}
        onShare={async () => {
          const give = await new Promise<boolean>((resolve) => {
            setAnswer(() => resolve)
            setGiveAsk({
              names: staged.map((entry) => entry.email),
              ...(levels ? { level: 'member' } : {})
            })
          })
          if (!give) {
            return false
          }
          setPeople([
            ...people,
            ...staged.map((entry): TeamSharePerson => ({
              kind: 'invite',
              key: entry.key,
              email: entry.email,
              level: 'member',
              emailed: true
            }))
          ])
          setStaged([])
          return true
        }}
        giveAsk={giveAsk}
        answerGive={(give) => {
          setGiveAsk(null)
          answer?.(give)
        }}
        onCancelStaged={() => setStaged([])}
        onRemove={(person) => drop(person.key)}
        removal={removal}
        onResend={() => {}}
        onShareAgain={async () => false}
        {...(levels
          ? {
              onSetLevel: async (person: TeamSharePerson, level: BotShareLevel) => {
                if (level === 'admin') {
                  const give = await new Promise<boolean>((resolve) => {
                    setAnswer(() => resolve)
                    setGiveAsk({ names: [teamSharePersonName(person)], level, makesAdmin: true })
                  })
                  if (!give) {
                    return false
                  }
                }
                setPeople((now) =>
                  now.map((entry) => (entry.key === person.key ? { ...entry, level } : entry))
                )
                return true
              }
            }
          : {})}
        onClose={() => {}}
        onShared={() => {}}
      />
    </div>
  )
}

const click = (selector: string) => () =>
  document.querySelector<HTMLButtonElement>(selector)?.click()
const clickText = (text: string) => () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === text)
    ?.click()

function scene(
  people: readonly PersonKey[],
  opts: {
    query?: string
    staged?: readonly StagedKey[]
    levels?: boolean
    refusal?: string
    owner?: TeamShareOwner
    interact?: () => void
  } = {}
) {
  return defineFixture({
    width: 760,
    render: () => <Scene people={people} {...opts} />,
    interact: opts.interact
  })
}

/** Orca people only: the owner, accounts with access, and an invite not in yet. */
export const people = scene(['alice', 'bo', 'dana'])

/** A typed email offers an invite. */
export const inviteEmail = scene(['alice', 'bo'], { query: 'priya@stably.ai' })

/** A team that only shares bots with its members: an outside pick stays and the field says why.
 *  Who was added before the rule stands there as blocked. */
export const outsideTeam = scene(['ben', 'zoe'], {
  levels: true,
  staged: ['dana'],
  refusal: 'Your team only shares bots with its members.',
  owner: { name: 'Nora Lind', email: 'nora@fernwood.example' }
})

/** Picked people wait in the field as chips; nothing is saved until Share. */
export const staged = scene(['alice', 'bo'], { staged: ['priya'] })

/** Share turns the same dialog into its confirm, in place. */
export const giveAccess = scene(['alice', 'bo'], {
  staged: ['priya'],
  interact: clickText('Share')
})

/** Several picks confirm once: the title counts them, the line under it names two and the rest. */
export const giveAccessSeveral = scene(['alice', 'bo'], {
  staged: ['priya', 'dana', 'sam'],
  interact: clickText('Share')
})

/** After Share: the invite is greyed out as Invited until they accept. */
export const invited = scene(['alice', 'bo', 'dana'])

/** The invite resolved: Dana has access as her Orca account. */
export const hasAccess = scene(['alice', 'bo', 'danaJoined'])

/** × on a person turns the dialog into the remove confirm, in place. */
export const removeConfirm = scene(['alice', 'bo', 'dana'], {
  interact: click('button[aria-label="Remove Alice Chen"]')
})

/** A pending invite's menu: Resend invite and Remove. */
export const inviteMenu = scene(['alice', 'bo', 'dana'], {
  interact: () => {
    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Invite actions for dana@example.com"]'
    )
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  }
})

/** Each answer: accepted, an account and an email invited but not in yet (greyed), and declined. */
export const answers = scene(['alice', 'boWaiting', 'dana', 'eli'])

/** One of each: has access, invited, declined. */
export const rows = scene(['alice', 'dana', 'eli'])

/** A declined person's menu: Share again and Remove. */
export const declinedMenu = scene(['alice', 'boWaiting', 'dana', 'eli'], {
  interact: () => {
    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Eli Ross"]'
    )
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  }
})

/** Their account came before the invite email went out: Resend invite and Remove. */
export const unmailedMenu = scene(['alice', 'boUnmailed'], {
  interact: () => {
    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Bo Park"]'
    )
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  }
})

const openMenu = (label: string) => () =>
  document
    .querySelector(`button[aria-label="${label}"]`)
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))

/** One list with a level and a menu for each person, and for the team. */
export const levels = scene(['kai', 'alice', 'dana', 'eli'], { levels: true })

/** Member and Admin with what each does, then Remove. */
export const levelMenu = scene(['kai', 'alice', 'dana'], {
  levels: true,
  interact: openMenu('Actions for Alice Chen')
})

/** The team has the bot as Members, or not at all. */
export const everyoneMenu = scene(['kai', 'alice'], {
  levels: true,
  interact: openMenu('Actions for Everyone in Acme')
})

/** Somebody new gets a Member's access, and the ask says what that still reaches. */
export const giveMember = scene(['kai'], {
  levels: true,
  staged: ['priya'],
  interact: clickText('Share')
})

/** Nobody added yet. */
export const onlyYou = scene([])

/** A long list scrolls; the Add field and the footer stay put. */
export const many = scene(['alice', 'bo', 'dana', 'mei', 'raj', 'lena', 'eli'])
