import { describe, expect, it } from 'vitest'
import {
  filterBotEntriesForView,
  mapAutomationsToCalendarEntries,
  mapBotItemsToCalendarEntries,
  sortCalendarBotEntries,
  type CalendarAutomationSource,
  type CalendarBotItemSource
} from './calendar-bot-sources'

describe('calendar bot read-only source aggregation', () => {
  it('maps real automations and open bot items without hardcoding bot identities', () => {
    const runAt = new Date(2026, 11, 25, 9, 30, 0, 0).getTime()
    const itemAt = new Date(2026, 11, 25, 14, 15, 0, 0).getTime()

    const automations: CalendarAutomationSource[] = [
      {
        id: 'auto-1',
        name: 'Morning digest',
        prompt: 'Collect daily status updates',
        enabled: true,
        nextRunAt: runAt,
        bot: { botId: 'bot-a' },
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=30'
      }
    ]

    const items: CalendarBotItemSource[] = [
      {
        uid: 'item-open',
        number: 7,
        owner: { botId: 'bot-a', name: 'Reporter Bot' },
        title: 'Approve weekly summary',
        description: 'Ready for review',
        status: 'needs_you',
        question: { gist: 'Publish summary now?' },
        wait: null,
        snoozedUntil: null,
        lastActivityAt: itemAt,
        createdAt: itemAt
      },
      {
        uid: 'item-closed',
        number: 6,
        owner: { botId: 'bot-a', name: 'Reporter Bot' },
        title: 'Archived item',
        description: null,
        status: 'done',
        question: null,
        wait: null,
        snoozedUntil: null,
        lastActivityAt: itemAt,
        createdAt: itemAt
      }
    ]

    const autoEntries = mapAutomationsToCalendarEntries(
      automations,
      [{ id: 'bot-a', name: 'Reporter Bot' }],
      'Orca Automation'
    )
    const botItemEntries = mapBotItemsToCalendarEntries(
      items,
      { id: 'bot-a', name: 'Reporter Bot', hostId: 'local' },
      'Orca Automation'
    )

    const merged = sortCalendarBotEntries([...autoEntries, ...botItemEntries])
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({
      kind: 'automation',
      title: 'Morning digest',
      botName: 'Reporter Bot',
      dateKey: '2026-12-25',
      timeLabel: '09:30',
      status: 'enabled'
    })
    expect(merged[1]).toMatchObject({
      kind: 'bot-item',
      title: 'Approve weekly summary',
      botName: 'Reporter Bot',
      dateKey: '2026-12-25',
      timeLabel: '14:15',
      status: 'needs_you',
      itemNumber: 7,
      summary: 'Publish summary now?'
    })

    expect(
      filterBotEntriesForView(merged, 'selected-date', '2026-12-25', '2026-12-25')
    ).toHaveLength(2)
    expect(filterBotEntriesForView(merged, 'completed', '2026-12-25', '2026-12-25')).toHaveLength(0)
  })

  it('maps one-off automation once.by and snoozed bot item timestamps accurately', () => {
    const onceTs = new Date(2026, 11, 28, 16, 45, 0, 0).getTime()
    const snoozeTs = new Date(2026, 11, 29, 10, 15, 0, 0).getTime()

    const autoEntries = mapAutomationsToCalendarEntries(
      [
        {
          id: 'auto-once',
          name: 'One-time release check',
          prompt: 'Verify release checklist',
          enabled: true,
          nextRunAt: 0,
          once: { by: onceTs },
          bot: { botId: 'bot-b' },
          rrule: ''
        }
      ],
      [{ id: 'bot-b', name: 'Release Bot' }],
      'Orca Automation'
    )
    expect(autoEntries).toHaveLength(1)
    expect(autoEntries[0]).toMatchObject({
      dateKey: '2026-12-28',
      timeLabel: '16:45',
      automationId: 'auto-once',
      botId: 'bot-b',
      botName: 'Release Bot'
    })

    const itemEntries = mapBotItemsToCalendarEntries(
      [
        {
          uid: 'item-snoozed',
          number: 22,
          owner: { botId: 'bot-b', name: 'Release Bot' },
          title: 'Follow up after deploy',
          description: 'Check logs',
          status: 'waiting',
          question: null,
          wait: { text: 'Waiting for 65s stability window' },
          snoozedUntil: snoozeTs,
          lastActivityAt: onceTs,
          createdAt: onceTs
        }
      ],
      { id: 'bot-b', name: 'Release Bot', hostId: 'local' },
      'Orca Automation'
    )
    expect(itemEntries).toHaveLength(1)
    expect(itemEntries[0]).toMatchObject({
      dateKey: '2026-12-29',
      timeLabel: '10:15',
      botId: 'bot-b',
      itemNumber: 22,
      summary: 'Waiting for 65s stability window'
    })
  })
})
