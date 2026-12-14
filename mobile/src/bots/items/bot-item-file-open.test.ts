import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { MobileFilePreviewRpcSender } from '../../files/preview/mobile-file-preview-operations'
import type { MobileFilePreviewHref } from '../../files/preview/mobile-file-preview-route'
import { openBotItemFile } from './bot-item-file-open'

function open(
  path: string,
  executionHost?: MobileFilePreviewHref['params']['executionHost'],
  client: MobileFilePreviewRpcSender | null = null
): { pushed: MobileFilePreviewHref[]; toasts: string[] } {
  const pushed: MobileFilePreviewHref[] = []
  const toasts: string[] = []
  openBotItemFile({
    path,
    router: { push: (href) => pushed.push(href) },
    client,
    hostId: 'host-1',
    executionHost,
    worktreeId: 'bot-home',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener only calls t(key, fallback, vars).
    t: ((_key: string, fallback: string) => fallback) as never,
    toast: (message) => toasts.push(message),
    onRequestClose: () => {},
    current: () => true
  })
  return { pushed, toasts }
}

it('opens notes.md at its line and forwards executionHost only for relayed servers', () => {
  const relayed = open('notes.md:12', 'runtime:studio')
  expect(relayed.toasts).toEqual([])
  expect(relayed.pushed.map((href) => href.params)).toEqual([
    expect.objectContaining({
      hostId: 'host-1',
      executionHost: 'runtime:studio',
      relativePath: 'notes.md',
      name: 'notes.md',
      line: '12'
    })
  ])

  const local = open('notes.md:12', LOCAL_EXECUTION_HOST_ID)
  expect(local.pushed[0]?.params.executionHost).toBeUndefined()
})

it('opens Windows-separated links in the folder and refuses relative paths that climb out', () => {
  const dotted = open('.\\notes.md')
  expect(dotted.toasts).toEqual([])
  expect(dotted.pushed[0]?.params).toMatchObject({ relativePath: 'notes.md', name: 'notes.md' })

  const nested = open('docs\\plan.md')
  expect(nested.pushed[0]?.params).toMatchObject({ relativePath: 'docs\\plan.md', name: 'plan.md' })

  for (const outside of ['../other/notes.md', 'docs\\..\\..\\notes.md', '~/notes.md']) {
    const refused = open(outside)
    expect(refused.pushed).toEqual([])
    expect(refused.toasts).toEqual(["{{path}} isn't in this bot's folder"])
  }

  // A POSIX name with a colon is not a drive path.
  expect(open('a:b.md').pushed[0]?.params).toMatchObject({ relativePath: 'a:b.md' })
})

it('opens an absolute path only where the host places it inside a bot folder, without a read grant', async () => {
  const where: Record<string, { worktree: string; relativePath: string | null }> = {
    '/bots/home/notes.md': { worktree: 'bot-home', relativePath: 'notes.md' },
    'C:\\bots\\home\\notes.md': { worktree: 'bot-home', relativePath: 'notes.md' },
    '/repos/app/report.md': { worktree: 'folder:app', relativePath: 'report.md' },
    '/etc/hosts': { worktree: 'bot-home', relativePath: null }
  }
  const client: MobileFilePreviewRpcSender = {
    sendRequest: async (_method, params) => {
      expect(params).toMatchObject({ existenceOnly: true })
      const pathText =
        params && typeof params === 'object' && 'pathText' in params ? String(params.pathText) : ''
      return {
        id: 'r',
        ok: true,
        result: { ...where[pathText], absolutePath: pathText, exists: true, isDirectory: false }
      }
    }
  }
  for (const inside of ['/bots/home/notes.md:3', 'C:\\bots\\home\\notes.md']) {
    const opened = open(inside, undefined, client)
    await vi.waitFor(() => expect(opened.pushed).toHaveLength(1))
    expect(opened.pushed[0]?.params).toMatchObject({
      worktreeId: 'bot-home',
      relativePath: 'notes.md'
    })
  }
  for (const [outside, message] of [
    [
      '/repos/app/report.md',
      "{{path}} isn't in this bot's folder. Open it from its workspace's Files."
    ],
    ['/etc/hosts', "{{path}} isn't in this bot's folder"]
  ]) {
    const refused = open(outside, undefined, client)
    await vi.waitFor(() => expect(refused.toasts).toEqual([message]))
    expect(refused.pushed).toEqual([])
  }
})
