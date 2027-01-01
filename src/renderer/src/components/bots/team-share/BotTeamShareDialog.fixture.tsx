import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { mascotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import type { BotSharePageShows } from '#shared/bots/sharing/bot-share-page'
import {
  teamShareSuggestions,
  type TeamShareAccess,
  type TeamShareOwner,
  type TeamSharePerson,
  type TeamShareSuggestion
} from './bot-team-share-people'
import { BotTeamShareDialog } from './BotTeamShareDialog'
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

const OWNER: TeamShareOwner = { name: 'Jinwoo Hong', email: 'jinwoo@stably.ai' }

const PEOPLE = {
  alice: { kind: 'account', key: 'alice', name: 'Alice Chen', email: 'alice@stably.ai' },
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
  eli: {
    kind: 'account',
    key: 'eli',
    name: 'Eli Ross',
    email: 'eli@stably.ai',
    answer: 'declined'
  },
  noor: {
    kind: 'account',
    key: 'noor',
    name: 'Noor Haddad',
    email: 'noor@example.com',
    viewOnly: true
  },
  omarInvited: {
    kind: 'invite',
    key: 'omar',
    email: 'omar@example.com',
    emailed: true,
    viewOnly: true
  }
} satisfies Record<string, TeamSharePerson>

type PersonKey = keyof typeof PEOPLE

const invite = (email: string): TeamShareSuggestion => ({ kind: 'invite', key: email, email })

const STAGED = {
  priya: invite('priya@stably.ai'),
  dana: invite('dana@example.com'),
  sam: invite('sam@stably.ai')
} satisfies Record<string, TeamShareSuggestion>

type StagedKey = keyof typeof STAGED

const NONE_STAGED: readonly StagedKey[] = []
const NONE_SHOWN: BotSharePageShows = {}

function Scene({
  people: initial,
  query: initialQuery = '',
  staged: initialStaged = NONE_STAGED,
  access: initialAccess = 'full',
  shows: initialShows = NONE_SHOWN
}: {
  people: readonly PersonKey[]
  query?: string
  staged?: readonly StagedKey[]
  access?: TeamShareAccess
  shows?: BotSharePageShows
}): React.JSX.Element {
  const [people, setPeople] = useState<TeamSharePerson[]>(initial.map((key) => PEOPLE[key]))
  const [query, setQuery] = useState(initialQuery)
  const [staged, setStaged] = useState<TeamShareSuggestion[]>(
    initialStaged.map((key) => STAGED[key])
  )
  const [access, setAccess] = useState(initialAccess)
  const [shows, setShows] = useState(initialShows)
  const [giveAsk, setGiveAsk] = useState<readonly string[] | null>(null)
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
        hostName="Jinwoo’s MacBook Pro"
        owner={OWNER}
        everyone={null}
        people={people}
        beyondTeam={false}
        query={query}
        onQueryChange={setQuery}
        suggestions={teamShareSuggestions(query, {}, 'full')}
        staged={staged}
        onStage={(suggestion) => {
          setQuery('')
          setStaged([...staged, suggestion])
        }}
        onUnstage={(suggestion) =>
          setStaged(staged.filter((entry) => entry.key !== suggestion.key))
        }
        access={access}
        onAccessChange={setAccess}
        otherAccess={null}
        page={
          access === 'view' || people.some((person) => person.viewOnly)
            ? {
                shows,
                saving: null,
                onShow: (part, shown) => setShows({ ...shows, [part]: shown || undefined })
              }
            : null
        }
        onShare={async () => {
          const give =
            access === 'view' ||
            (await new Promise<boolean>((resolve) => {
              setAnswer(() => resolve)
              setGiveAsk(staged.map((entry) => entry.email))
            }))
          if (!give) {
            return false
          }
          setPeople([
            ...people,
            ...staged.map((entry): TeamSharePerson => ({
              kind: 'invite',
              key: entry.key,
              email: entry.email,
              emailed: true,
              ...(access === 'view' ? { viewOnly: true } : {})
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
        locked={false}
        onCancelStaged={() => setStaged([])}
        onRemove={(person) => drop(person.key)}
        removal={removal}
        onResend={() => {}}
        onShareAgain={async () => false}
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
    access?: TeamShareAccess
    shows?: BotSharePageShows
    interact?: () => void
  } = {}
) {
  const { interact, ...start } = opts
  return defineFixture({
    width: 760,
    render: () => <Scene people={people} {...start} />,
    interact
  })
}

/** Orca people only: the owner, accounts with access, and an invite not in yet. */
export const people = scene(['alice', 'bo', 'dana'])

/** A typed email offers an invite. */
export const inviteEmail = scene(['alice', 'bo'], { query: 'priya@stably.ai' })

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

/** View only picked: no full-access warning, and what the page adds, all off. */
export const viewOnlyPicked = scene(['alice'], { access: 'view', staged: ['priya'] })

/** View-only people beside someone with full access, with one part of the page on. */
export const viewOnlyPeople = scene(['alice', 'noor', 'omarInvited'], {
  shows: { itemTitles: true }
})

/** Nobody added yet. */
export const onlyYou = scene([])

/** A long list scrolls; the Add field and the footer stay put. */
export const many = scene(['alice', 'bo', 'dana', 'mei', 'raj', 'lena', 'eli'])
