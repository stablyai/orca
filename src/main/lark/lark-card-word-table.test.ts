import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import table from './lark-card-word-table.json'

const LOCALES = join(import.meta.dirname, '../../renderer/src/i18n/locales')
const LANGUAGES = {
  en_us: 'en',
  zh_cn: 'zh',
  zh_hk: 'zh-Hant',
  ja_jp: 'ja',
  ko_kr: 'ko',
  es_es: 'es',
  fr_fr: 'fr',
  pt_br: 'pt',
  ru_ru: 'ru',
  de_de: 'de'
}
const CHAT = 'components.native-chat'
/** Card word → the app's entry that says the same. */
const APP_WORDS = {
  done: 'auto.components.AgentStateDot.done',
  failed: 'auto.components.AgentStateDot.failed',
  stopped: `${CHAT}.subagents.stateHeading.stopped`,
  working: `${CHAT}.status.working`,
  stop: `${CHAT}.approval.stop`,
  seconds: `${CHAT}.duration.seconds`,
  minutesSeconds: `${CHAT}.duration.minutesSeconds`,
  hoursMinutesSeconds: `${CHAT}.duration.hoursMinutesSeconds`,
  allow: `${CHAT}.approval.allow`,
  deny: `${CHAT}.approval.deny`,
  allowForSession: `${CHAT}.approval.allowForSession`,
  approvePlan: `${CHAT}.approval.plan.approve`,
  keepPlanning: `${CHAT}.approval.plan.keepPlanning`,
  yes: `${CHAT}.approval.yes`,
  no: `${CHAT}.approval.no`,
  Searching: `${CHAT}.tool.row.searching`,
  'Updating the plan': `${CHAT}.tool.runLivePlanOne`,
  Using: 'notifications.agentTool.using',
  Reading: 'bots.lookSteps.reading'
}

const words: Record<string, Record<string, string>> = table
const blanks = (text: string) => (text.match(/\{\{\w+\}\}/g) ?? []).sort()

describe('lark card word table', () => {
  it.each(Object.entries(LANGUAGES))('%s says what the app says', (language, locale) => {
    const catalog: unknown = JSON.parse(readFileSync(join(LOCALES, `${locale}.json`), 'utf8'))
    const appWord = (path: string): string =>
      String(
        path
          .split('.')
          .reduce<unknown>(
            (at, key) => Object.entries(at ?? {}).find(([k]) => k === key)?.[1],
            catalog
          )
      ).replace(/\{\{(tool|place)\}\}/, '{{detail}}')
    const expected = Object.fromEntries(
      Object.entries(APP_WORDS).map(([word, path]) => [word, appWord(path)])
    )
    if (language === 'fr_fr') {
      // The app has two; this is the one for work in progress.
      expected.working = appWord('auto.components.feature.tips.FeatureTipActions.working')
    }
    expect(words[language]).toMatchObject(expected)
  })

  it('has every word, with the same blanks, in each language', () => {
    for (const language of Object.keys(LANGUAGES)) {
      const filled = Object.entries(words[language]!).map(([word, text]) => [word, blanks(text)])
      expect(filled).toEqual(
        Object.entries(table.en_us).map(([word, text]) => [word, blanks(text)])
      )
    }
  })
})
