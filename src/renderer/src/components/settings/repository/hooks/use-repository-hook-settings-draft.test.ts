// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  RepoHookSettings,
  RepoHookSettingsChanges
} from '#shared/workspace-setup/orca-yaml-hook-types'
import { applyHookSettingsChanges } from '#shared/workspace-setup/repo-hook-settings-defaults'
import {
  useRepositoryHookSettingsDraft,
  type SaveHookSettings
} from './use-repository-hook-settings-draft'

afterEach(() => vi.unstubAllGlobals())

/** The page, the project's owner, and a second client; the owner takes one save at a time, in order. */
function openPage() {
  vi.stubGlobal('api', { app: { onAutomaticUnload: () => () => {} } })
  let owner: RepoHookSettings = {
    mode: 'auto',
    setupRunPolicy: 'run-by-default',
    setupAgentStartupPolicy: 'start-immediately',
    scripts: { setup: 'old', archive: 'old archive' }
  }
  const saves: { changes: RepoHookSettingsChanges; answer: (saved: boolean) => void }[] = []
  let isApplied = false
  const onUpdateHookSettings: SaveHookSettings = (_settings, changes) =>
    new Promise((resolve) => saves.push({ changes, answer: resolve }))
  const { result, rerender } = renderHook(
    (props: { hookSettings: RepoHookSettings; project: string }) =>
      useRepositoryHookSettingsDraft({
        repo: { hookSettings: props.hookSettings },
        repoHostIdentity: props.project,
        onUpdateHookSettings,
        keepsFailedChanges: true
      }),
    { initialProps: { hookSettings: owner, project: 'mine' } }
  )
  const type = (setup: string): void => act(() => result.current.updateScriptDraft('setup', setup))
  const other = (changes: RepoHookSettingsChanges): void => {
    owner = applyHookSettingsChanges(owner, changes)
  }
  /** The oldest save reaches the owner; its answer may come later. */
  const arrives = (): void => {
    other(saves[0]!.changes)
    isApplied = true
  }
  const answer = async (saved: boolean): Promise<void> => {
    if (saved && !isApplied) {
      arrives()
    }
    isApplied = false
    await act(async () => saves.shift()!.answer(saved))
    if (saved) {
      rerender({ hookSettings: owner, project: 'mine' })
    }
  }
  return {
    type,
    save: (setup: string) => {
      type(setup)
      act(() => result.current.commitScriptDraft())
    },
    wait: (isOn: boolean) =>
      act(() =>
        result.current.updateHookSettingsPolicyDraft({
          setupAgentStartupPolicy: isOn ? 'wait-for-setup' : 'start-immediately'
        })
      ),
    other,
    arrives,
    saved: () => answer(true),
    fails: () => answer(false),
    leaves: () => act(() => result.current.flushScriptDraftOnUnmount(null)),
    switchesProject: () => rerender({ hookSettings: { ...owner }, project: 'another' }),
    settle: async () => {
      // An older server would get the page's whole settings for an empty save.
      expect(saves.map((save) => save.changes)).not.toContainEqual({})
      while (saves.length > 0) {
        await act(async () => {
          const next = saves.shift()!
          if (!isApplied) {
            other(next.changes)
          }
          isApplied = false
          next.answer(true)
        })
      }
      return [owner.scripts.setup, owner.setupAgentStartupPolicy, owner.scripts.archive]
    }
  }
}

type Page = ReturnType<typeof openPage>
const OFF = 'start-immediately'
const ON = 'wait-for-setup'

const orders: [string, (page: Page) => Promise<void> | void, string[]][] = [
  [
    'A fails while B is on its way',
    async (page) => {
      page.save('A')
      page.save('B')
      await page.fails()
      page.arrives()
      page.other({ setup: 'theirs' })
    },
    ['theirs', OFF, 'old archive']
  ],
  [
    'A fails, then B is saved',
    async (page) => {
      page.save('A')
      page.save('B')
      await page.fails()
      await page.saved()
      page.other({ setup: 'theirs' })
    },
    ['theirs', OFF, 'old archive']
  ],
  [
    'B, still being typed when A fails, is sent',
    async (page) => {
      page.save('A')
      page.type('B')
      page.other({ archive: 'theirs' })
      await page.fails()
    },
    ['B', OFF, 'theirs']
  ],
  [
    'an undo to A, typed while A and B run, is sent',
    async (page) => {
      page.save('A')
      page.save('B')
      page.type('A')
      await page.saved()
      page.other({ archive: 'theirs' })
      await page.saved()
    },
    ['A', OFF, 'theirs']
  ],
  [
    'of a failed save, only the field not replaced since is sent again',
    async (page) => {
      page.type('A')
      page.wait(true)
      page.save('B')
      await page.fails()
      page.arrives()
      page.other({ setup: 'theirs' })
    },
    ['theirs', ON, 'old archive']
  ],
  [
    'a saved field is not sent again with its replaced neighbour',
    async (page) => {
      page.type('A')
      page.wait(true)
      page.type('B')
      await page.saved()
      page.other({ setupAgentStartupPolicy: OFF })
    },
    ['B', OFF, 'old archive']
  ],
  [
    'Wait on fails while Wait off is on its way',
    async (page) => {
      page.wait(true)
      page.wait(false)
      await page.fails()
      page.arrives()
      page.other({ setupAgentStartupPolicy: ON })
    },
    ['old', ON, 'old archive']
  ],
  [
    'an edit on its way is not sent twice',
    (page) => {
      page.save('A')
      page.arrives()
      page.other({ setup: 'theirs' })
    },
    ['theirs', OFF, 'old archive']
  ],
  [
    'a failed edit is sent again',
    async (page) => {
      page.save('A')
      page.other({ archive: 'theirs' })
      await page.fails()
    },
    ['A', OFF, 'theirs']
  ]
]

it.each(
  orders.flatMap(([name, play, expected]) =>
    (['leaves', 'switchesProject'] as const).map((end) => ({ name, play, expected, end }))
  )
)('$name, then the user $end', async ({ play, expected, end }) => {
  const page = openPage()
  await play(page)
  page[end]()
  expect(await page.settle()).toEqual(expected)
})
