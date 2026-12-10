import { afterEach, describe, expect, it, vi } from 'vitest'
import { JIRA_IMAGE_BUDGETS } from '../../../../shared/jira/jira-attachment-image'

const { reads } = vi.hoisted(() => {
  const reads: { reference: string; resolve: (blob: Blob) => void }[] = []
  return { reads }
})

vi.mock('./runtime-jira-image-client', () => ({
  readRuntimeJiraImage: (_target: unknown, reference: string) =>
    new Promise<Blob>((resolve) => reads.push({ reference, resolve }))
}))
vi.mock('../rpc/environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRevision: () => 1,
  onRuntimeEnvironmentsRetired: () => () => {},
  onRuntimeEnvironmentRevisionsChanged: () => () => {}
}))

const { acquireJiraImageUrl, clearJiraImageCache } = await import('./runtime-jira-image-cache')
const target = { kind: 'environment', environmentId: 'env' } as const
const image = (): Blob => new Blob([new Uint8Array([1])], { type: 'image/png' })

async function flushReads(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve()
  }
}

async function acquireLoaded(reference: string, kind: 'attachment' | 'avatar') {
  const acquired = acquireJiraImageUrl(target, reference, kind, new AbortController().signal)
  await flushReads()
  reads.find((read) => read.reference === reference)?.resolve(image())
  return acquired
}

afterEach(() => {
  clearJiraImageCache()
  reads.length = 0
})

describe('runtime Jira image cache budgets', () => {
  it('keeps attachment capacity when mounted avatars fill the avatar budget', async () => {
    const { maxCacheEntries } = JIRA_IMAGE_BUDGETS.avatar
    for (let index = 0; index < maxCacheEntries; index += 1) {
      await acquireLoaded(`avatar-${index}`, 'avatar')
    }
    await expect(acquireLoaded('avatar-overflow', 'avatar')).rejects.toThrow(
      'Jira image cache is full.'
    )
    await expect(acquireLoaded('attachment', 'attachment')).resolves.toMatchObject({
      url: expect.any(String)
    })
  })

  it('downloads queued attachments before queued avatars', async () => {
    const signal = new AbortController().signal
    const pending = ['a', 'b', 'c', 'd', 'e'].map((id) =>
      acquireJiraImageUrl(target, `avatar-${id}`, 'avatar', signal)
    )
    pending.push(acquireJiraImageUrl(target, 'attachment', 'attachment', signal))
    await flushReads()
    expect(reads.map((read) => read.reference)).toEqual(['avatar-a', 'avatar-b', 'avatar-c'])
    reads[0].resolve(image())
    await flushReads()
    expect(reads.at(-1)?.reference).toBe('attachment')
    for (const read of reads) {
      read.resolve(image())
    }
    await flushReads()
    for (const read of reads) {
      read.resolve(image())
    }
    await Promise.allSettled(pending)
  })

  it('queues a full page of avatars past their read budget while attachments still load first', async () => {
    const signal = new AbortController().signal
    const avatars = Array.from({ length: 50 }, (_, index) =>
      acquireJiraImageUrl(target, `page-${index}`, 'avatar', signal)
    )
    await flushReads()
    expect(reads).toHaveLength(3)
    const attachment = acquireJiraImageUrl(target, 'attachment', 'attachment', signal)
    await flushReads()
    reads[0].resolve(image())
    await flushReads()
    expect(reads.at(-1)?.reference).toBe('attachment')
    for (let round = 0; round < 50 && reads.length < 51; round += 1) {
      reads.forEach((read) => read.resolve(image()))
      await flushReads()
    }
    reads.forEach((read) => read.resolve(image()))
    await expect(attachment).resolves.toMatchObject({ url: expect.any(String) })
    const loaded = await Promise.all(avatars)
    expect(new Set(loaded.map((avatar) => avatar.url)).size).toBe(50)
  })
})
