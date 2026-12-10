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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener accepts an identity translator for these path checks.
    t: ((key: string) => key) as never,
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

it('opens Windows-separated links in the folder and refuses drive and UNC paths', () => {
  const dotted = open('.\\notes.md')
  expect(dotted.toasts).toEqual([])
  expect(dotted.pushed[0]?.params).toMatchObject({ relativePath: 'notes.md', name: 'notes.md' })

  const nested = open('docs\\plan.md')
  expect(nested.pushed[0]?.params).toMatchObject({ relativePath: 'docs\\plan.md', name: 'plan.md' })

  for (const outside of [
    '/workspace/report.md',
    'C:\\bots\\home\\notes.md',
    'c:/bots/notes.md',
    '\\\\srv\\share\\a.md',
    '\\notes.md'
  ]) {
    const refused = open(outside)
    expect(refused.pushed).toEqual([])
    expect(refused.toasts).toEqual(['bots.items.link.filePathGuidance'])
  }

  // A POSIX name with a colon is not a drive path.
  expect(open('a:b.md').pushed[0]?.params).toMatchObject({ relativePath: 'a:b.md' })
})
