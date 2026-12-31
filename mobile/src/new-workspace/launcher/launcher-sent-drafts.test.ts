// Guards against losing a task whose create failed after the launcher closed, or sending it twice.
import { beforeEach, expect, it, vi } from 'vitest'
import {
  launcherMessage,
  readLauncherFiles,
  sendableLauncherPhotoBytes
} from './launcher-bot-photos'

const storage = vi.hoisted(() => ({ readable: true, writable: true }))
const store = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../drafts/host-draft-backend', () => ({
  hostDraftBackend: (key: string) => ({
    read: async () =>
      storage.readable ? { ok: true, value: store.get(key) ?? null } : { ok: false },
    write: async (value: unknown) => {
      if (!storage.writable) {
        return false
      }
      store.set(key, value)
      return true
    }
  })
}))
vi.mock('../../terminal/history/terminal-input-history', () => ({
  recordTerminalInputHistory: () => {}
}))

const row = { key: 'host\0draft:workspaceCreate::host', hostId: 'host' }
const text = { prompt: 'fix the bug', note: 'urgent', attachments: '' }
const saved = () => store.get(row.key)

/** The launcher in a newly started app, on what the last one saved. */
async function launchApp() {
  vi.resetModules()
  const drafts = await import('../../drafts/durable-draft-fields')
  const sends = await import('./launcher-sent-drafts')
  await drafts.loadDurableDraftFields(row.key, row.hostId)
  return {
    ...sends,
    ...(await import('./move-launcher-draft')),
    retry: () => drafts.loadDurableDraftFields(row.key, row.hostId, 'retry'),
    type: (field: string, value: string) =>
      drafts.updateDurableDraftField(row.key, field, value, row.hostId),
    save: () => drafts.persistDurableDraftFields(row.key)
  }
}

async function sendTask() {
  const app = await launchApp()
  app.type('prompt', text.prompt)
  app.type('note', text.note)
  const sent = app.sendLauncherDraft(row, text)
  await app.save()
  expect(saved()).not.toHaveProperty('prompt')
  return { app, sent }
}

beforeEach(() => store.clear())

it('puts a failed task back before what was typed since', async () => {
  const { app, sent } = await sendTask()
  app.type('prompt', 'next task')
  await sent.finish({ restore: 'all', notice: 'No disk space' })
  expect(saved()).toEqual({
    prompt: 'fix the bug\n\nnext task',
    note: 'urgent',
    notice: 'No disk space'
  })
})

it('puts back a branch picked without text only along with its project', async () => {
  const source = {
    name: 'fix-login',
    autoName: '',
    linkedWorkItem: null,
    base: { baseBranch: 'origin/login' },
    branch: { refName: 'origin/login', localBranchName: 'login' },
    reuseEligibleBranch: null,
    reuseSelectedBranch: false,
    branchCreateIntent: false,
    forkPushWarning: null
  }
  const app = await launchApp()
  const { hasRestoredSource, holdLauncherSource } = await import('./launcher-restored-source')
  const blank = { prompt: '', note: '', attachments: '' }
  const release = holdLauncherSource(row.key)
  await app.sendLauncherDraft(row, blank, 'project A', source).finish({ restore: 'all' })
  // The open form's branch was typed for another project.
  expect(saved()).toBeUndefined()
  expect(hasRestoredSource(row.key)).toBe(false)

  // Without its project, the text would be saved under whichever one the open form shows.
  const task = { prompt: 'fix the bug', note: '', attachments: '' }
  await app.sendLauncherDraft(row, task, 'project A', source).finish({ restore: 'all' })
  expect(saved()).toEqual({ project: 'project A', prompt: 'fix the bug' })
  expect(hasRestoredSource(row.key)).toBe(false)
  app.type('project', '')
  app.type('prompt', '')
  release()

  await app.sendLauncherDraft(row, blank, 'project A', source).finish({ restore: 'all' })
  expect(saved()).toEqual({ project: 'project A' })
  expect(hasRestoredSource(row.key)).toBe(true)

  app.type('prompt', 'task')
  await app.save()
  store.set('other\0draft:workspaceCreate::other', { prompt: 'moving' })
  const drafts = await import('../../drafts/durable-draft-fields')
  await drafts.loadDurableDraftFields('other\0draft:workspaceCreate::other', 'other')
  await app.moveLauncherDraft('other', 'host', (id) => `files on ${id}`, 'project B')
  expect(saved()).toMatchObject({ project: 'project B' })
  expect(hasRestoredSource(row.key)).toBe(false)
})

it('keeps nothing of a task that was sent', async () => {
  const { sent } = await sendTask()
  await sent.finish({})
  expect(saved()).toBeNull()
})

it('brings a task back when the app was closed during its create', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  try {
    const { sent } = await sendTask()
    await sent.ask()
    const app = await launchApp()
    app.recoverCutOffSends(row)
    await app.save()
    expect(saved()).not.toHaveProperty('prompt')
    vi.setSystemTime(11 * 60_000)
    app.recoverCutOffSends(row)
    await app.save()
    expect(saved()).toMatchObject({ prompt: 'fix the bug', note: 'urgent' })
    expect(saved()).not.toHaveProperty('sending')
  } finally {
    vi.useRealTimers()
  }
})

it('brings a task back at once when the app was closed before the computer was asked', async () => {
  await sendTask()
  const app = await launchApp()
  app.recoverCutOffSends(row)
  await app.save()
  expect(saved()).toEqual({ prompt: 'fix the bug', note: 'urgent' })
})

it('merges a failed send with newer saved text after an unreadable row recovers', async () => {
  const { app, sent } = await sendTask()
  app.type('prompt', 'newer')
  await app.save()
  storage.readable = false
  try {
    await sent.finish({ restore: 'all' })
  } finally {
    storage.readable = true
  }
  await app.retry()
  app.recoverCutOffSends(row)
  await app.save()
  expect(saved()).toEqual({ prompt: 'fix the bug\n\nnewer', note: 'urgent' })
})

it('moves text once, keeps files on their host and preserves the destination warning', async () => {
  const app = await launchApp()
  const target = 'other\0draft:workspaceCreate::other'
  store.set(target, { prompt: 'existing', notice: 'check first', botChoice: 'old recipient' })
  app.type('prompt', 'task')
  app.type('attachments', 'files')
  await app.save()
  storage.writable = false
  try {
    expect(await app.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, null)).toBe(false)
    expect(saved()).toMatchObject({ prompt: 'task', attachments: 'files' })
  } finally {
    storage.writable = true
  }
  expect(await app.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, null)).toEqual({
    project: null
  })
  await app.save()
  expect(saved()).toEqual({ attachments: 'files' })
  expect(store.get(target)).not.toHaveProperty('botChoice')
  expect(store.get(target)).toMatchObject({
    prompt: 'task\n\nexisting',
    notice: 'check first\nfiles on host'
  })
})

it('keeps the destination checkout when switching without text', async () => {
  const app = await launchApp()
  const target = 'other\0draft:workspaceCreate::other'
  const existing = { prompt: 'other task', project: 'other project', runHost: 'runtime:server' }
  store.set(target, existing)
  expect(await app.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, 'source')).toEqual({
    project: null
  })
  expect(store.get(target)).toEqual(existing)
})

it('restores the original checkout when a later create finishes first', async () => {
  const app = await launchApp()
  app.type('project', 'carried-project')
  app.type('prompt', text.prompt)
  const first = app.sendLauncherDraft(
    row,
    { ...text, note: '' },
    'checkout:["runtime:server","first"]'
  )
  app.type('project', 'checkout:["local","second"]')
  app.type('prompt', 'another task')
  const second = app.sendLauncherDraft(row, { ...text, prompt: 'another task', note: '' })
  await second.finish({})
  await first.finish({ restore: 'all' })
  expect(saved()).toEqual({ project: 'checkout:["runtime:server","first"]', prompt: 'fix the bug' })
})

const photo = (path: string, bytes = 1, bot = 'bot A') => ({
  name: 'Image',
  path,
  target: 'host',
  photo: { bot, bytes }
})

it('attaches only the chosen photo when the same path is also typed', () => {
  const typed = 'compare @/store/a.jpg'
  const { photos, prompt } = launcherMessage([photo('/store/a.jpg')], typed, 'host', 'bot A')
  expect([photos.paths, photos.text()]).toEqual([['/store/a.jpg'], typed])
  expect(prompt).toBe(`${typed}\n@"/store/a.jpg"`)
})

it.each(['bot B', null])('keeps a restored photo from recipient %s', async (recipient) => {
  const app = await launchApp()
  const attachments = JSON.stringify([photo('/store/a.jpg')])
  app.type('attachments', attachments)
  await app.sendLauncherDraft(row, { ...text, attachments }).finish({ restore: 'all' })
  const { readDurableDraftFields } = await import('../../drafts/durable-draft-fields')
  const files = readLauncherFiles(readDurableDraftFields(row.key).attachments ?? '')
  expect(launcherMessage(files, 'hi', 'host', recipient)).toMatchObject({
    prompt: 'hi',
    photos: { paths: [] },
    otherBotPhotos: true
  })
  expect(launcherMessage(files, 'hi', 'host', 'bot A').photos.paths).toEqual(['/store/a.jpg'])
})

// Agents refuse the whole message past either limit, or later once a chat holds many large images.
it('holds photos to what one message can carry', () => {
  const over = (count: number, bytes: number) =>
    launcherMessage(Array(count).fill(photo('/a.png', bytes)), '', 'host', 'bot A').overLimit
  const mib = 1024 * 1024
  expect([over(20, 1), over(21, 1)]).toEqual([null, 'count'])
  expect([over(16, 4 * mib), over(17, 4 * mib)]).toEqual([null, 'bytes'])

  const png = (width: number) => {
    const bytes = Buffer.from('89504e470d0a1a0a0000000d4948445200000000000000010806000000', 'hex')
    bytes.writeUInt32BE(width, 16)
    return bytes.toString('base64')
  }
  expect(sendableLauncherPhotoBytes(png(2000), [])).toBe(29)
  expect(sendableLauncherPhotoBytes(png(2001), [])).toBeNull()
  expect(sendableLauncherPhotoBytes(png(2000).slice(0, 24), [])).toBeNull()
  expect(sendableLauncherPhotoBytes(png(2000), Array(20).fill(photo('/a.png')))).toBeNull()
})
