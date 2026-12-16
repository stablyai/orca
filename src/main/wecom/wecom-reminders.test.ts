import { it, expect } from 'vitest'
import { advanceJob, reminderCommand, type WeComJob } from './wecom-reminders'

it('limits reminder changes to the sender and chat and skips missed intervals', () => {
  const jobs: WeComJob[] = []
  const input = {
    text: '每隔2小时提醒大家休息',
    externalId: 'a:group:test',
    senderUserId: 'me',
    msgid: 'm1'
  }
  const command = reminderCommand(input, 1000)
  const receipt = command?.(jobs)
  expect(reminderCommand(input, 600000)?.(jobs)).toBe(receipt)
  expect(jobs).toHaveLength(1)
  expect(jobs[0]).toMatchObject({ interval: 7200000, due: 7201000, text: '休息' })
  expect(advanceJob(jobs[0]!, 21602000)?.due).toBe(28801000)
  const text = `/cancel-reminder ${jobs[0]!.id}`
  reminderCommand({ ...input, text, senderUserId: 'other' }, 2000)?.(jobs)
  reminderCommand({ ...input, text, externalId: 'a:single:me' }, 2000)?.(jobs)
  expect(jobs).toHaveLength(1)
  reminderCommand({ ...input, text }, 2000)?.(jobs)
  expect(jobs).toHaveLength(0)
})
