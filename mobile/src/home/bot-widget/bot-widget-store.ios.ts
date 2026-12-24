import { keptBotsRevoked } from '../../bots/hosts/kept-server-bot-listings'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { translate } from '../../i18n/mobile-i18n'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import { botWidget } from './bot-widget-layout'
import {
  BOT_WIDGET_AUTOMATIC,
  botWidgetSnapshotChanged,
  botWidgetSnapshotSchema,
  buildBotWidgetSnapshot,
  EMPTY_BOT_WIDGET_SNAPSHOT,
  keepBotWidgetHosts,
  type BotWidgetSnapshot,
  type BotWidgetSource
} from './bot-widget-snapshot'
import { buildBotWidgetTimeline } from './bot-widget-timeline'

// What the widget holds, read back from it once per launch: the app keeps no second copy to clear.
let held: BotWidgetSnapshot | null = null
// The language of this launch's last write; null until one, since an app update can change the layout.
let writtenFor: string | null = null
// One at a time, so a sync begun before an unpairing can't write that computer's bots back after it.
let queue: Promise<void> = Promise.resolve()

function enqueue(step: () => Promise<void>): void {
  queue = queue
    .then(step)
    .catch((error: unknown) => console.warn('Bot widget could not be updated', error))
}

async function readHeld(): Promise<BotWidgetSnapshot> {
  if (held === null) {
    const [entry] = await botWidget.getTimeline()
    const parsed = botWidgetSnapshotSchema.safeParse(entry?.props)
    held = parsed.success ? parsed.data : EMPTY_BOT_WIDGET_SNAPSHOT
  }
  return held
}

function write(snapshot: BotWidgetSnapshot): void {
  botWidget.updateTimeline(
    buildBotWidgetTimeline({
      snapshot,
      now: Date.now(),
      intlLocale: getUiIntlLocale(),
      t: translate
    })
  )
  const options = [
    {
      name: translate('home.botWidget.automatic', 'Automatic'),
      value: BOT_WIDGET_AUTOMATIC
    },
    ...snapshot.bots.map((bot) => ({ name: bot.name, value: bot.pick }))
  ]
  for (const parameter of ['bot1', 'bot2', 'bot3', 'bot4'] as const) {
    botWidget.setConfigurationParameterEnum(parameter, options)
  }
  held = snapshot
}

/** Hands Home's bots to the widget. `relabel` changes with the language, which rewrites its words. */
export function syncBotWidget(source: BotWidgetSource, relabel: string): void {
  enqueue(async () => {
    const previous = await readHeld()
    const built = keepBotWidgetHosts(
      buildBotWidgetSnapshot(source, previous),
      (id) => !keptBotsRevoked(id)
    )
    if (writtenFor === relabel && !botWidgetSnapshotChanged(previous, built)) {
      return
    }
    // Asked at write time: Home's own list can still hold a computer another screen just unpaired.
    const paired = new Set((await loadHostCatalog()).map((host) => host.id))
    write(keepBotWidgetHosts(built, (id) => paired.has(id)))
    writtenFor = relabel
  })
}

/** Unpairing takes the computer's bots off the widget at once, not at Home's next update. */
export function forgetBotWidgetHost(pairedHostId: string): void {
  enqueue(async () => {
    const previous = await readHeld()
    const kept = keepBotWidgetHosts(previous, (id) => id !== pairedHostId)
    // Until this write lands, the next sync must write too, even if Home shows nothing new.
    writtenFor = null
    if (kept.bots.length !== previous.bots.length) {
      write(kept)
    }
  })
}
