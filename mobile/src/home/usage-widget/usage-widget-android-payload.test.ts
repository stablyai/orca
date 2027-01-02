import { afterAll, expect, it } from 'vitest'
import { SUPPORTED_UI_LOCALES } from '#shared/i18n/ui-locale'
import { getWindowResetLabel } from '../../accounts/usage/usage-selectors'
import { activateMobileUiLocale, translate } from '../../i18n/mobile-i18n'
import {
  ANDROID_USAGE_WIDGET_SLOT,
  buildAndroidUsageWidgetPayload
} from './usage-widget-android-payload'

afterAll(() => activateMobileUiLocale('en'))

// The widget fills these templates as time passes (UsageWidgetModel.kt fill()), so a template that loses
// its slot or drifts from the Usage tab would show other times than the app, or broken ones, while it is closed.
it('fills each time template to the wording the Usage tab shows, in every UI language', async () => {
  const fill = (template: string, value: string | number) =>
    template.replaceAll(ANDROID_USAGE_WIDGET_SLOT, String(value))
  for (const locale of SUPPORTED_UI_LOCALES) {
    await activateMobileUiLocale(locale)
    const { labels } = buildAndroidUsageWidgetPayload({
      summary: { version: 2, hosts: [] },
      display: 'remaining',
      paired: true,
      t: translate
    })
    const { minute, hour, day } = labels
    for (const [minutes, duration] of [
      [1, fill(minute, 1)],
      [3 * 60 + 54, `${fill(hour, 3)} ${fill(minute, 54)}`],
      [2 * 1440 + 21 * 60, `${fill(day, 2)} ${fill(hour, 21)}`]
    ] as const) {
      const window = {
        usedPercent: 0,
        windowMinutes: 300,
        resetsAt: minutes * 60_000,
        resetDescription: null
      }
      expect(fill(labels.resetsIn, duration), locale).toBe(
        getWindowResetLabel(window, 0, translate)
      )
    }
    expect(fill(labels.updatedAgo, '5m'), locale).toBe(
      translate('home.usage.updatedAgo', 'Updated {{time}} ago', { time: '5m' })
    )
    expect(fill(labels.percentLeft, 58), locale).toBe(
      translate('accounts.usage.percentLeft', '{{value}}% left', { value: 58 })
    )
    // Edit widget reads these to TalkBack with the agent's name in the slot.
    expect(fill(labels.moveUp, 'Claude'), locale).toBe(
      translate('home.usage.widgetMoveAgentUp', 'Move {{agent}} up', { agent: 'Claude' })
    )
    expect(fill(labels.moveDown, 'Claude'), locale).toBe(
      translate('home.usage.widgetMoveAgentDown', 'Move {{agent}} down', { agent: 'Claude' })
    )
    expect(labels.windowBoth, locale).toContain(labels.session)
    expect(labels.windowBoth, locale).toContain(labels.weekly)
  }
})

// UsageWidgetModel.kt reads these fields and shows 0% once resetsAt passes; without the time it would
// keep the old number.
it('hands the widget a limit as read with its reset time, also after that time', () => {
  const { hosts } = buildAndroidUsageWidgetPayload({
    summary: {
      version: 2,
      hosts: [
        {
          id: 'studio',
          name: 'Studio',
          online: false,
          snapshotAt: 1000,
          providers: [
            {
              provider: 'claude',
              updatedAt: 1000,
              windows: [
                {
                  key: 'weekly:0',
                  kind: 'weekly',
                  label: '7d',
                  usedPercent: 97,
                  windowMinutes: 10_080,
                  resetsAt: 2000
                }
              ]
            }
          ]
        }
      ]
    },
    display: 'used',
    paired: true,
    t: translate
  })
  expect(hosts).toEqual([
    {
      id: 'studio',
      name: 'Studio',
      online: false,
      snapshotAt: 1000,
      providers: [
        {
          id: 'claude',
          title: 'Claude',
          updatedAt: 1000,
          windows: [
            {
              kind: 'weekly',
              label: '7d',
              usedPercent: 97,
              windowMinutes: 10_080,
              resetsAt: 2000
            }
          ]
        }
      ]
    }
  ])
})
