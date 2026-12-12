import { useEffect, useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { useAppStore } from '@/store'
import {
  publishBots,
  setBotHostListing,
  stampBotHost,
  type BotHostListing
} from '@/lib/bot-catalog-snapshot'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { PortalContainerContext } from '../ui/portal-container-context'
import { Button } from '../ui/button'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_ACCESS_COPY } from '../../../../shared/bots/bot-access-copy'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { BotAccessConnector } from '../../../../shared/bots/bot-access-reach'
import { base, stub } from './bot-connectors-host-fixture'
import { useConfirmBotAccess, type BotAccessConfirm } from './bot-access-confirm'

// The fixed dialog portals into a transformed box to reproduce narrow widths inside the fixture.
// Without a width it portals to the page, so the browser viewport stands in for the app window.
const bot: Bot = { ...base, name: 'Researcher', google: false, permissionMode: 'ask' }

type Person = BotAccessConfirm['people'][number]
const dana: Person = { id: 'U-dana', name: 'Dana', identity: '@dana' }
const many: Person[] = [dana, { id: 'U-lee', name: 'Lee' }, { id: 'U-sam', name: 'Sam' }]
const longName: Person = {
  id: 'U-max',
  name: 'Maximiliana Fernández-Oyelaran',
  identity: '@maximiliana.fernandez-oyelaran'
}
const longHandle: Person = {
  ...longName,
  identity: '@maximiliana.fernandez-oyelaran.operations-north-america'
}

const PLACES: Record<BotAccessConnector, { connector: string; workspace: string | null }> = {
  slack: { connector: 'Slack', workspace: 'Acme' },
  github: { connector: 'GitHub', workspace: null },
  linear: { connector: 'Linear', workspace: 'Acme' },
  discord: { connector: 'Discord', workspace: 'Northstar Labs' },
  telegram: { connector: 'Telegram', workspace: '@scout_a8f29c10fe_bot' },
  lark: { connector: 'Feishu', workspace: 'Northstar Labs' }
}

// A paired server whose verified machine name is one long unbroken word.
const LONG_ENVIRONMENT = 'access-long-host'
const LONG_HOST = toRuntimeExecutionHostId(LONG_ENVIRONMENT)
const LONG_MACHINE = 'build-agent-0123456789abcdef0123456789abcdef.eu-west-3.compute.internal'

/** This computer, and the paired server when the scenario runs there. */
function hostListing(longHost: boolean): BotHostListing {
  const local: BotHostListing['hosts'][number] = { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }
  const server: BotHostListing['hosts'][number] = { hostId: LONG_HOST, state: 'live' }
  return { hosts: longHost ? [local, server] : [local], updateNeeded: [] }
}

type FixtureLanguage = 'en' | 'zh-Hant'

/** Resolves once this render's I18nProvider has applied `language`; call it in setup, before render.
 *  Why: the page is reused, so a zh-Hant fixture before this one leaves i18n in zh-Hant, and a
 *  confirm opened before the switch keeps the labels it was built with. */
function watchLanguage(language: FixtureLanguage): Promise<void> {
  // The requested language's own locale, not whatever i18n happens to be on now.
  const expected = loadRendererUiLanguage(language)
  const applied = new Promise<boolean>((resolve, reject) => {
    // The previous fixture's provider was unmounted and cancelled, so the next run to finish
    // (loading true, then false) is the one this render's provider starts for `language`.
    const stop = useLanguageReadiness.subscribe((state, previous) => {
      if (previous.loading && !state.loading) {
        clearTimeout(timer)
        stop()
        resolve(state.error)
      }
    })
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`Timed out waiting for the i18n provider to apply ${language}`))
    }, 5000)
  })
  return Promise.all([expected, applied]).then(([locale, failed]) => {
    if (failed) {
      throw new Error(`The i18n provider could not load ${language}`)
    }
    if (i18n.language !== locale) {
      throw new Error(`The i18n provider settled on ${i18n.language}, not ${locale}`)
    }
  })
}

function Open({
  grant,
  queued,
  languageReady
}: {
  grant: BotAccessConfirm
  /** A second request, queued behind the first while its dialog is open. */
  queued?: BotAccessConfirm
  languageReady: Promise<void>
}): null {
  const confirm = useConfirmBotAccess()
  useEffect(() => {
    let live = true
    // The confirm's labels are read when it opens, so it opens only in the settled language.
    // A failed language load surfaces through the fixture's interact, which awaits the same promise.
    void languageReady.then(
      () => {
        if (live) {
          void confirm(grant)
          if (queued) {
            void confirm(queued)
          }
        }
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [confirm, grant, queued, languageReady])
  return null
}

// Opens on a click, as Who can ask does, so a pointer or keyboard open can be checked for focus rings.
function Trigger({
  grant,
  review
}: {
  grant: BotAccessConfirm
  review: boolean
}): React.JSX.Element {
  const confirm = useConfirmBotAccess()
  return (
    <Button
      variant="outline"
      size="sm"
      className="m-4"
      onClick={() => void confirm(grant, review ? () => {} : undefined)}
    >
      {review ? BOT_ACCESS_COPY.review : '+ Add people'}
    </Button>
  )
}

function Stage({
  width,
  grant,
  trigger,
  queued,
  languageReady
}: {
  width?: number
  grant: BotAccessConfirm
  trigger?: 'add' | 'review'
  queued?: BotAccessConfirm
  languageReady: Promise<void>
}): React.JSX.Element {
  const [box, setBox] = useState<HTMLElement | null>(null)
  const confirmation = (
    <ConfirmationDialogProvider>
      {trigger ? (
        <Trigger grant={grant} review={trigger === 'review'} />
      ) : (
        <Open grant={grant} queued={queued} languageReady={languageReady} />
      )}
    </ConfirmationDialogProvider>
  )
  if (width === undefined) {
    return confirmation
  }
  return (
    <div
      ref={setBox}
      className="relative translate-x-0 bg-background"
      // At 280 the wrapped rows run taller; the capture stops at this box, not the dialog.
      style={{ width, height: width === 280 ? 460 : 340 }}
    >
      {box ? (
        <PortalContainerContext.Provider value={box}>
          {confirmation}
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

// Looks only where this fixture's dialog portals: its stage in the frame, or the page without one.
async function waitForDialog(root: HTMLElement): Promise<void> {
  const deadline = performance.now() + 3000
  while (!root.querySelector('[data-slot="dialog-content"]')) {
    // A render that already failed keeps its own error instead of this timeout's.
    if (root.ownerDocument.documentElement.dataset.fixtureState === 'error') {
      return
    }
    if (performance.now() > deadline) {
      throw new Error('Timed out waiting for the access review dialog')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function accessFixture(options: {
  /** Omitted: the dialog sits in the page viewport, for window-size and zoom checks. */
  width?: 420 | 360 | 280
  people: Person[]
  bot?: Partial<Bot>
  connector?: BotAccessConnector
  /** The app's new-chat setting is the agent's own, so the starting mode can't be read. */
  unknownMode?: true
  trigger?: 'add' | 'review'
  /** Clicks the trigger once the language settles; without it a trigger waits for a person. */
  autoClick?: true
  /** Defaults to English, set and awaited before every open, even in a reused page. */
  language?: FixtureLanguage
  /** The bot runs on a paired server named `LONG_MACHINE`. */
  longHost?: true
  /** Opens on mount with a second request, for these people, queued behind it. */
  queuedPeople?: Person[]
}) {
  const { width, longHost } = options
  const language = options.language ?? 'en'
  const connector = options.connector ?? 'slack'
  const asked: Bot = { ...bot, ...options.bot }
  // Stamped as that server's listing would stamp it.
  const subject = longHost ? stampBotHost(LONG_HOST, asked) : asked
  const grant: BotAccessConfirm = {
    botName: subject.name,
    people: options.people,
    details: { bot: subject, connector },
    ...PLACES[connector]
  }
  const queued = options.queuedPeople ? { ...grant, people: options.queuedPeople } : undefined
  // One watch per render, started in setup and shared by the on-mount open and the capture.
  let languageReady: Promise<void> = Promise.reject(new Error('Fixture setup did not run'))
  languageReady.catch(() => {})
  const dialogRoot = (frame: HTMLElement): HTMLElement =>
    width === undefined ? frame.ownerDocument.body : frame
  return defineFixture({
    // The frame's own p-4 padding sits around the stage.
    width: width === undefined ? undefined : width + 32,
    setup: () => {
      // Before the store change below, so it sees the provider run that change starts.
      languageReady = watchLanguage(language)
      // Rejection is reported by interact; this only keeps an unawaited copy from going unhandled.
      languageReady.catch(() => {})
      // A fixture before this one in the same page may have listed a paired server.
      setBotHostListing(hostListing(longHost === true))
      // The confirm reads the bot as listed now, so the host lists this scenario's bot.
      stub({ linearLinked: false, composio: false, bots: [subject] })
      if (longHost) {
        listLongHost(subject)
      }
      // The provider follows the store, so both settle on this fixture's language.
      useAppStore.setState((state) =>
        state.settings ? { settings: { ...state.settings, uiLanguage: language } } : {}
      )
      if (options.unknownMode) {
        // The agent's own permission: Orca can't read where new conversations start.
        useAppStore.setState((state) =>
          state.settings ? { settings: { ...state.settings, agentPermissionDefault: 'own' } } : {}
        )
      }
    },
    render: () => (
      <Stage
        width={width}
        grant={grant}
        trigger={options.trigger}
        queued={queued}
        languageReady={languageReady}
      />
    ),
    interact: async (frame) => {
      await languageReady
      if (options.trigger && !options.autoClick) {
        return
      }
      if (options.trigger) {
        const trigger = frame.querySelector('button')
        if (!trigger) {
          throw new Error('Access review trigger missing')
        }
        trigger.click()
      }
      // The confirmation surface is lazy-loaded, so the dialog can mount after the first paint.
      await waitForDialog(dialogRoot(frame))
      const locale = await loadRendererUiLanguage(language)
      if (i18n.language !== locale) {
        throw new Error(`The access review opened in ${i18n.language}, not ${locale}`)
      }
    }
  })
}

function listLongHost(subject: Bot): void {
  publishBots([subject], undefined, LONG_HOST)
  const environment = publicRuntimeEnvironment({ id: LONG_ENVIRONMENT, pairingRevision: 1 })
  const store = useAppStore.getState()
  store.setRuntimeEnvironments([environment])
  store.applyRuntimeHostStatusSnapshot({
    environmentId: environment.id,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      ...createCompatibleRuntimeStatusResponse(environment.id).result,
      machineName: LONG_MACHINE
    }
  })
}

const scenarios = {
  OneAskSlack: { people: [dana] },
  OneFullGoogleGitHub: {
    people: [dana],
    bot: { permissionMode: 'full-access', google: true } satisfies Partial<Bot>,
    connector: 'github' as const
  },
  ThreePeople: { people: many },
  LongName: { people: [longName] },
  // Every fact row at once (computer, approvals, Google, Slack), each as long as it gets.
  LongestFacts: {
    people: [longHandle],
    bot: {
      name: 'ProjectOperationsCoordinatorNorthAmerica',
      permissionMode: 'full-access',
      google: true
    } satisfies Partial<Bot>
  },
  UnknownPermission: {
    people: [dana],
    bot: { permissionMode: undefined },
    unknownMode: true as const
  }
}

export const oneAskSlack420 = accessFixture({ width: 420, ...scenarios.OneAskSlack })
export const oneAskSlack360 = accessFixture({ width: 360, ...scenarios.OneAskSlack })
export const oneFullGoogleGitHub420 = accessFixture({
  width: 420,
  ...scenarios.OneFullGoogleGitHub
})
export const oneFullGoogleGitHub360 = accessFixture({
  width: 360,
  ...scenarios.OneFullGoogleGitHub
})
export const threePeople420 = accessFixture({ width: 420, ...scenarios.ThreePeople })
export const threePeople360 = accessFixture({ width: 360, ...scenarios.ThreePeople })
export const longName420 = accessFixture({ width: 420, ...scenarios.LongName })
export const longName360 = accessFixture({ width: 360, ...scenarios.LongName })
const longSlackReview = {
  width: 280,
  ...scenarios.OneAskSlack,
  bot: { name: 'ProjectOperationsCoordinator' },
  trigger: 'review',
  autoClick: true
} as const
export const longSlackReviewEnglish280 = accessFixture({ ...longSlackReview, language: 'en' })
export const longSlackReviewTraditionalChinese280 = accessFixture({
  ...longSlackReview,
  language: 'zh-Hant'
})
export const longestFacts280 = accessFixture({ width: 280, ...scenarios.LongestFacts })
// Size the page to the app window, e.g. 600x400 at the largest UI zoom (1.2^5): about 241x161.
export const longestFactsInWindow = accessFixture(scenarios.LongestFacts)
// Two requests in a small window: answering the first opens the second at its title.
export const queuedInWindow = accessFixture({ ...scenarios.LongestFacts, queuedPeople: [dana] })
// Closed: open Review… by keyboard or pointer to see where focus starts in a small window.
export const reviewInWindow = accessFixture({ ...scenarios.LongestFacts, trigger: 'review' })
// Every fact row, on a paired server whose machine name is one unbroken word.
export const longHost280 = accessFixture({ width: 280, ...scenarios.LongestFacts, longHost: true })
export const longHostInWindow = accessFixture({ ...scenarios.LongestFacts, longHost: true })
export const unknownPermission420 = accessFixture({ width: 420, ...scenarios.UnknownPermission })
export const unknownPermission360 = accessFixture({ width: 360, ...scenarios.UnknownPermission })
// Closed: click or Tab-and-Enter "+ Add people" to see where focus lands and whether it shows a ring.
export const mouseOpen420 = accessFixture({ width: 420, ...scenarios.OneAskSlack, trigger: 'add' })
