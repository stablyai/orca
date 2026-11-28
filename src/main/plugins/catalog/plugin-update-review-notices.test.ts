import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { PluginUpdateReviewNotice } from '../../../shared/plugins/catalog/plugin-update-policy'
import { PluginUpdateReviewNotices } from './plugin-update-review-notices'

const PLUGIN = 'demo-publisher.demo-plugin'
const WINDOW = 1
const OTHER_WINDOW = 2

let dir: string
let held: Record<string, { version: string; reason: 'access' }>
let firstDocument: AbortController
let otherDocument: AbortController

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plugin-update-review-notices-'))
  held = { [PLUGIN]: { version: '2.0.0', reason: 'access' } }
  firstDocument = new AbortController()
  otherDocument = new AbortController()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** A fresh instance over the same folder is what a restart sees. */
function launch(onReleased: (owner: number) => void = () => undefined): PluginUpdateReviewNotices {
  return new PluginUpdateReviewNotices({
    pluginsDataDir: dir,
    getHeld: () => held,
    findName: () => 'Demo Plugin',
    isKillListed: () => false,
    onReleased
  })
}

const versions = (notices: { pluginKey: string; version: string }[]): string[] =>
  notices.map(({ pluginKey, version }) => `${pluginKey}@${version}`)

it('a notice whose toast failed to show is offered again, then told exactly once, across restarts', async () => {
  const notices = launch()
  const first = await notices.take(WINDOW, firstDocument.signal)
  expect(versions(first)).toEqual([`${PLUGIN}@2.0.0`])

  // The toast's chunk failed to load: nothing was on screen, so nothing is recorded as told.
  await notices.settle(WINDOW, firstDocument.signal, { shown: false, notices: first })
  await expect(readFile(join(dir, 'plugin-update-review-notified.json'), 'utf8')).rejects.toThrow()

  const retried = await notices.take(WINDOW, firstDocument.signal)
  expect(versions(retried)).toEqual([`${PLUGIN}@2.0.0`])
  // Even a late positive settlement from the same document and version belongs to the old offer.
  await notices.settle(WINDOW, firstDocument.signal, { shown: true, notices: first })
  await expect(readFile(join(dir, 'plugin-update-review-notified.json'), 'utf8')).rejects.toThrow()
  await notices.settle(WINDOW, firstDocument.signal, { shown: true, notices: retried })

  expect(await notices.take(WINDOW, firstDocument.signal)).toEqual([])
  expect(await launch().take(WINDOW, firstDocument.signal)).toEqual([])
})

it('a notice taken but never settled before a restart is told on the next launch', async () => {
  expect(versions(await launch().take(WINDOW, firstDocument.signal))).toEqual([`${PLUGIN}@2.0.0`])
  expect(versions(await launch().take(WINDOW, otherDocument.signal))).toEqual([`${PLUGIN}@2.0.0`])
})

it('document loss after a valid confirmation keeps that version settled', async () => {
  const releases: number[] = []
  const notices = launch((owner) => releases.push(owner))
  const taken = await notices.take(WINDOW, firstDocument.signal)
  const committed = notices.settle(WINDOW, firstDocument.signal, { shown: true, notices: taken })
  firstDocument.abort()
  await committed
  expect(await notices.take(OTHER_WINDOW, otherDocument.signal)).toEqual([])
  expect(releases).toEqual([])
  expect(await launch().take(OTHER_WINDOW, otherDocument.signal)).toEqual([])
})

it.each(['owner lost', 'chunk failed'])(
  'a second running window is prompted to take an unsettled notice when the first %s',
  async (reason) => {
    const retries: Promise<PluginUpdateReviewNotice[]>[] = []
    const notices = launch((owner) => {
      expect(owner).toBe(WINDOW)
      retries.push(notices.take(OTHER_WINDOW, otherDocument.signal, true))
    })
    const taken = await notices.take(WINDOW, firstDocument.signal)
    expect(versions(taken)).toEqual([`${PLUGIN}@2.0.0`])
    expect(await notices.take(OTHER_WINDOW, otherDocument.signal)).toEqual([])
    expect(await notices.take(WINDOW, firstDocument.signal)).toEqual([])
    if (reason === 'owner lost') {
      firstDocument.abort()
    } else {
      await notices.settle(WINDOW, firstDocument.signal, { shown: false, notices: taken })
    }
    await notices.settle(WINDOW, firstDocument.signal, { shown: true, notices: taken })
    expect(retries).toHaveLength(1)
    const retried = await retries[0]
    expect(versions(retried)).toEqual([`${PLUGIN}@2.0.0`])
    await notices.settle(WINDOW, new AbortController().signal, { shown: true, notices: retried })
    await expect(
      readFile(join(dir, 'plugin-update-review-notified.json'), 'utf8')
    ).rejects.toThrow()
    await notices.settle(OTHER_WINDOW, otherDocument.signal, { shown: true, notices: retried })
    expect(await launch().take(OTHER_WINDOW, otherDocument.signal)).toEqual([])
  }
)

it('a failed recovery load does not trigger another immediate handoff', async () => {
  const releases: number[] = []
  const notices = launch((owner) => releases.push(owner))
  const first = await notices.take(WINDOW, firstDocument.signal)
  await notices.settle(WINDOW, firstDocument.signal, { shown: false, notices: first })
  const retry = await notices.take(OTHER_WINDOW, otherDocument.signal, true)
  await notices.settle(OTHER_WINDOW, otherDocument.signal, { shown: false, notices: retry })
  expect(releases).toEqual([WINDOW])
  expect(versions(await notices.take(WINDOW, firstDocument.signal))).toEqual([`${PLUGIN}@2.0.0`])
})

it('settling an older version does not record it over a newer one taken since', async () => {
  const notices = launch()
  const older = await notices.take(WINDOW, firstDocument.signal)
  held = { [PLUGIN]: { version: '3.0.0', reason: 'access' } }
  const newer = await notices.take(WINDOW, firstDocument.signal)
  await notices.settle(WINDOW, firstDocument.signal, { shown: true, notices: older })
  await expect(readFile(join(dir, 'plugin-update-review-notified.json'), 'utf8')).rejects.toThrow()
  await notices.settle(WINDOW, firstDocument.signal, { shown: true, notices: newer })
  expect(await launch().take(WINDOW, firstDocument.signal)).toEqual([])
})
