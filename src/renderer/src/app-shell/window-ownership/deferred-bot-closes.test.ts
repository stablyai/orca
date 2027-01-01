// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { BOT_FOLDER_KEY } from '@/components/bots/folders/bot-folder-preference'
import { keepDeferredCloses, takeDeferredCloses } from './deferred-bot-closes'

it.each(['list', 'session'])('resumes only the remaining close after %s writes fail', (fault) => {
  const folders = ['team', 'other'].map((id) => ({
    id,
    name: id,
    icon: 'Layers',
    folded: false,
    keys: [`local/${id}`]
  }))
  const pending: [string, Set<string>][] = folders.map(({ id }) => [id, new Set([id])])
  const owner = { claims: [], ownerByWorkspace: {} }
  const storage = sessionStorage
  keepDeferredCloses(folders, pending)
  expect(takeDeferredCloses(owner).map(({ id }) => id)).toEqual(['team', 'other'])
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.getItem(key),
    removeItem: (key: string) => storage.removeItem(key),
    setItem(key: string, value: string) {
      if (fault === 'session' || key === `${BOT_FOLDER_KEY}.deferred`) {
        throw new DOMException('Refused write', 'QuotaExceededError')
      }
      storage.setItem(key, value)
    }
  })
  try {
    keepDeferredCloses(folders, pending.slice(1))
    expect(takeDeferredCloses(owner).map(({ id }) => id)).toEqual(['other'])
    keepDeferredCloses(folders, [])
    expect(takeDeferredCloses(owner)).toEqual([])
    expect(storage.length).toBe(0)
  } finally {
    vi.unstubAllGlobals()
    sessionStorage.clear()
  }
})
