import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { MobileFilePreviewHref } from '../../files/preview/mobile-file-preview-route'
import { openBotItemFile } from './bot-item-file-open'

function open(
  path: string,
  executionHost?: MobileFilePreviewHref['params']['executionHost']
): { pushed: MobileFilePreviewHref[]; toasts: string[] } {
  const pushed: MobileFilePreviewHref[] = []
  const toasts: string[] = []
  openBotItemFile({
    path,
    router: { push: (href) => pushed.push(href) },
    hostId: 'host-1',
    executionHost,
    worktreeId: 'bot-home',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener only calls t(key, fallback, vars).
    t: ((_key: string, fallback: string) => fallback) as never,
    toast: (message) => toasts.push(message),
    onRequestClose: () => {}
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
